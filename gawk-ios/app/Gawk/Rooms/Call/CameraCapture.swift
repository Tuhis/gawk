import AVFoundation
import CoreMedia
import os

/// This participant's camera (docs/98 D7, D11): captured upright — the
/// connection's rotation follows the device (docs/93 D32: the wire carries
/// no orientation) — converted to the Camera rung by the broadcaster's
/// `FrameConverter`, pushed to the core, and shown locally as the self view
/// (never a round trip through the relay).
///
/// The Simulator has no camera: a debug build there (or one started with
/// `-gawkTestCamera`) draws a moving test pattern instead, as the
/// broadcaster's test source does.
final class CameraCapture: NSObject, @unchecked Sendable, AVCaptureVideoDataOutputSampleBufferDelegate {
    /// The self view: the upright frames, as they are sent.
    let previewLayer: AVSampleBufferDisplayLayer
    private let watcher: RoomWatcher
    private let queue = DispatchQueue(label: "fi.ioio.gawk.camera", qos: .userInteractive)
    private let converter = FrameConverter()
    private let log = Logger(subsystem: "fi.ioio.gawk", category: "camera")
    private var session: AVCaptureSession?
    private var output: AVCaptureVideoDataOutput?
    private var coordinator: AVCaptureDevice.RotationCoordinator?
    private var rotationObservation: NSKeyValueObservation?
    private(set) var position: AVCaptureDevice.Position = .front
    #if DEBUG
    private var testTimer: DispatchSourceTimer?
    private var testFrame: UInt64 = 0
    private var testPool: CVPixelBufferPool?
    #endif

    @MainActor
    init(watcher: RoomWatcher) {
        self.watcher = watcher
        let layer = AVSampleBufferDisplayLayer()
        layer.videoGravity = .resizeAspectFill
        previewLayer = layer
        super.init()
    }

    /// Whether the app may use the camera, asking when it hasn't yet.
    static func requestAccess() async -> Bool {
        if usesTestSource { return true }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: return true
        case .notDetermined: return await AVCaptureDevice.requestAccess(for: .video)
        default: return false
        }
    }

    /// The device has a camera the app can open; false in the Simulator.
    static var hasCamera: Bool {
        AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .front) != nil
            || AVCaptureDevice.default(for: .video) != nil
    }

    static var usesTestSource: Bool {
        #if DEBUG
        ProcessInfo.processInfo.arguments.contains("-gawkTestCamera") || !hasCamera
        #else
        false
        #endif
    }

    /// Whether there is a camera to switch to.
    static var canSwitch: Bool {
        AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back) != nil
            && AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .front) != nil
    }

    /// Starts the camera at `position`. A second start while running does
    /// nothing: a quick double tap must not open a second session.
    func start(position: AVCaptureDevice.Position) {
        queue.async { [self] in
            guard session == nil else { return }
            self.position = position
            #if DEBUG
            if Self.usesTestSource {
                guard testTimer == nil else { return }
                startTestSource()
                return
            }
            #endif
            configure(position: position)
        }
    }

    func stop() {
        queue.async { [self] in
            #if DEBUG
            testTimer?.cancel()
            testTimer = nil
            #endif
            rotationObservation = nil
            coordinator = nil
            session?.stopRunning()
            session = nil
            output = nil
            previewLayer.sampleBufferRenderer.flush(removingDisplayedImage: true, completionHandler: nil)
        }
    }

    /// Front ⇄ back (docs/93 §4.6). The old camera stops first: a phone
    /// can't hold both. The broadcast and its roster entry stay; the core
    /// rebuilds the encoder from the first frame of the new size.
    func switchCamera(to next: AVCaptureDevice.Position) {
        queue.async { [self] in
            position = next
            guard session != nil else { return }
            session?.stopRunning()
            session = nil
            configure(position: position)
        }
    }

    private func configure(position: AVCaptureDevice.Position) {
        guard
            let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: position)
                ?? AVCaptureDevice.default(for: .video),
            let input = try? AVCaptureDeviceInput(device: device)
        else {
            log.error("no camera")
            return
        }
        let s = AVCaptureSession()
        s.beginConfiguration()
        if s.canSetSessionPreset(.hd1280x720) { s.sessionPreset = .hd1280x720 }
        if s.canAddInput(input) { s.addInput(input) }
        let out = AVCaptureVideoDataOutput()
        out.videoSettings = [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        ]
        out.alwaysDiscardsLateVideoFrames = true
        out.setSampleBufferDelegate(self, queue: queue)
        if s.canAddOutput(out) { s.addOutput(out) }
        s.commitConfiguration()
        // Upright pixels, whatever way the phone is held (docs/93 D32).
        let coordinator = AVCaptureDevice.RotationCoordinator(device: device, previewLayer: nil)
        output = out
        applyRotation(coordinator.videoRotationAngleForHorizonLevelCapture)
        rotationObservation = coordinator.observe(\.videoRotationAngleForHorizonLevelCapture, options: [.new]) {
            [weak self] c, _ in
            let angle = c.videoRotationAngleForHorizonLevelCapture
            self?.queue.async { [weak self] in self?.applyRotation(angle) }
        }
        self.coordinator = coordinator
        session = s
        s.startRunning()
    }

    /// On `queue`: the capture connection turns its frames upright.
    private func applyRotation(_ angle: CGFloat) {
        guard let connection = output?.connection(with: .video), connection.isVideoRotationAngleSupported(angle)
        else { return }
        connection.videoRotationAngle = angle
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard let pixels = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        deliver(pixels, pts: CMSampleBufferGetPresentationTimeStamp(sampleBuffer))
    }

    /// One upright frame: to the encoder, and to the self view.
    private func deliver(_ pixels: CVPixelBuffer, pts: CMTime) {
        let pts100 = MediaSink.ticks(pts)
        let plan = watcher.cameraPlan(
            width: UInt32(CVPixelBufferGetWidth(pixels)), height: UInt32(CVPixelBufferGetHeight(pixels)),
            rotation: .r0, pts100ns: pts100)
        guard let upright = converter.convert(pixels, plan: plan) else { return }
        withExtendedLifetime(upright) {
            watcher.cameraPushVideo(pixelBuffer: pixelBufferHandle(upright), pts100ns: pts100)
        }
        if let sample = try? MediaSamples.videoSampleBuffer(pixelBuffer: upright, pts: pts, displayImmediately: true) {
            previewLayer.sampleBufferRenderer.enqueue(sample)
        }
    }

    #if DEBUG
    /// A moving test pattern at 640 × 480, 15 fps: a hue sweep and a band
    /// that counts frames, so a face shows motion in the Simulator.
    private func startTestSource() {
        let attrs: [String: Any] = [
            kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
            kCVPixelBufferWidthKey as String: 640,
            kCVPixelBufferHeightKey as String: 480,
            kCVPixelBufferIOSurfacePropertiesKey as String: [String: Any](),
        ]
        CVPixelBufferPoolCreate(nil, nil, attrs as CFDictionary, &testPool)
        let t = DispatchSource.makeTimerSource(queue: queue)
        t.schedule(deadline: .now(), repeating: .milliseconds(66))
        t.setEventHandler { [weak self] in self?.testTick() }
        t.resume()
        testTimer = t
    }

    private func testTick() {
        guard let testPool else { return }
        var out: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, testPool, &out)
        guard let pb = out else { return }
        CVPixelBufferLockBaseAddress(pb, [])
        let f = Int(testFrame)
        for plane in 0..<2 {
            guard let base = CVPixelBufferGetBaseAddressOfPlane(pb, plane) else { continue }
            let stride = CVPixelBufferGetBytesPerRowOfPlane(pb, plane)
            let rows = CVPixelBufferGetHeightOfPlane(pb, plane)
            let bytes = base.assumingMemoryBound(to: UInt8.self)
            for r in 0..<rows {
                let row = bytes + r * stride
                if plane == 0 {
                    let band = abs(r - (f * 4) % rows) < 10
                    memset(row, band ? 235 : Int32(60 + (r / 3) % 120), stride)
                } else {
                    // Chroma pairs drift through the hues.
                    let u = UInt8(128 + Int(60 * sin(Double(f) / 20)))
                    let v = UInt8(128 + Int(60 * cos(Double(f + r) / 25)))
                    var i = 0
                    while i + 1 < stride {
                        row[i] = u
                        row[i + 1] = v
                        i += 2
                    }
                }
            }
        }
        CVPixelBufferUnlockBaseAddress(pb, [])
        testFrame += 1
        deliver(pb, pts: CMClockGetTime(CMClockGetHostTimeClock()))
    }
    #endif
}
