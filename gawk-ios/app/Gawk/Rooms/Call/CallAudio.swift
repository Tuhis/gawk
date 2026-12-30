import AVFoundation
import os

/// Who owns the audio session's category (docs/98 D2). The stream players
/// set `.playback` each time they start; while a call holds the session it
/// is `.playAndRecord` / `.videoChat`, and they leave it alone.
enum CallAudioSession {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var held = false

    static var isHeld: Bool { lock.withLock { held } }

    static func hold(_ on: Bool) {
        lock.withLock { held = on }
    }
}

/// What the audio needs from the core: the mixed voice to play and the
/// microphone's blocks to send. The core's `RoomWatcher` is one; tests use
/// their own.
protocol VoiceIO: Sendable {
    func voiceRender(frames: UInt32) -> [Float]
    func voicePushMic(samples: [Float])
}

extension RoomWatcher: VoiceIO {}

/// The converter's input block runs synchronously inside `convert`.
private final class Once: @unchecked Sendable {
    var fed = false
}

/// Room voice's audio I/O (docs/98 D1, D3): one `AVAudioEngine`. With the
/// microphone, the input has voice processing on — Apple's echo canceller,
/// noise suppressor and AGC — and its processed signal, as 48 kHz mono, goes
/// to the core in blocks. Received voice is pulled from the core's mixer by
/// a source node in the same engine, so the echo canceller hears it. Listen
/// only never opens the microphone. One instance serves one join on one
/// watcher: `CallModel` builds a fresh one each time.
final class CallAudio: @unchecked Sendable {
    private let engine = AVAudioEngine()
    private let watcher: any VoiceIO
    private let log = Logger(subsystem: "fi.ioio.gawk", category: "call-audio")
    private var source: AVAudioSourceNode?
    private var converter: AVAudioConverter?
    private var running = false
    private var tapped = false
    /// Starts the engine; a test makes it fail.
    var startEngine: (AVAudioEngine) throws -> Void = { try $0.start() }
    /// 48 kHz mono float: what the core takes and gives.
    static let voiceFormat = AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1)!

    init(watcher: any VoiceIO) {
        self.watcher = watcher
    }

    /// Asks for the microphone; true when allowed.
    static func requestMicrophone() async -> Bool {
        await AVAudioApplication.requestRecordPermission()
    }

    /// Starts the session and the engine. `microphone`: capture too. A
    /// start that throws undoes what it set up, so a retry starts clean
    /// (a second input tap on the same bus is an AVAudioEngine crash).
    func start(microphone: Bool) throws {
        guard !running else { return }
        do {
            try setUp(microphone: microphone)
        } catch {
            tearDown()
            throw error
        }
    }

    private func setUp(microphone: Bool) throws {
        CallAudioSession.hold(true)
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(
            .playAndRecord, mode: .videoChat,
            options: [.defaultToSpeaker, .allowBluetooth, .allowBluetoothA2DP, .mixWithOthers])
        try session.setPreferredIOBufferDuration(0.01)
        try session.setActive(true)

        let watcher = self.watcher
        let format = Self.voiceFormat
        let node = AVAudioSourceNode(format: format) { _, _, frameCount, audioBufferList -> OSStatus in
            let samples = watcher.voiceRender(frames: frameCount)
            let buffers = UnsafeMutableAudioBufferListPointer(audioBufferList)
            for buffer in buffers {
                guard let data = buffer.mData?.assumingMemoryBound(to: Float.self) else { continue }
                let n = min(Int(frameCount), samples.count)
                samples.withUnsafeBufferPointer { src in
                    if let base = src.baseAddress { data.update(from: base, count: n) }
                }
                if n < Int(frameCount) {
                    (data + n).update(repeating: 0, count: Int(frameCount) - n)
                }
            }
            return noErr
        }
        engine.attach(node)
        engine.connect(node, to: engine.mainMixerNode, format: format)
        source = node

        if microphone {
            let input = engine.inputNode
            try input.setVoiceProcessingEnabled(true)
            // The room's streams stay audible under the call.
            input.voiceProcessingOtherAudioDuckingConfiguration = .init(
                enableAdvancedDucking: false, duckingLevel: .min)
            let inFormat = input.outputFormat(forBus: 0)
            converter = AVAudioConverter(from: inFormat, to: format)
            input.installTap(onBus: 0, bufferSize: 480, format: inFormat) { [weak self] buffer, _ in
                self?.push(buffer)
            }
            tapped = true
        }
        engine.prepare()
        try startEngine(engine)
        running = true
    }

    private func push(_ buffer: AVAudioPCMBuffer) {
        guard let converter else { return }
        let ratio = Self.voiceFormat.sampleRate / buffer.format.sampleRate
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio + 16)
        guard let out = AVAudioPCMBuffer(pcmFormat: Self.voiceFormat, frameCapacity: capacity) else { return }
        let once = Once()
        nonisolated(unsafe) let input = buffer
        var error: NSError?
        converter.convert(to: out, error: &error) { _, status in
            if once.fed {
                status.pointee = .noDataNow
                return nil
            }
            once.fed = true
            status.pointee = .haveData
            return input
        }
        guard error == nil, let data = out.floatChannelData?[0], out.frameLength > 0 else { return }
        let samples = Array(UnsafeBufferPointer(start: data, count: Int(out.frameLength)))
        watcher.voicePushMic(samples: samples)
    }

    func stop() {
        guard running else { return }
        tearDown()
    }

    /// The core this instance plays from and sends to.
    var io: any VoiceIO { watcher }

    /// Whether a source node is attached (for tests).
    var hasSource: Bool { source != nil }

    /// Undoes whatever `setUp` got to, running or not.
    private func tearDown() {
        running = false
        if tapped {
            engine.inputNode.removeTap(onBus: 0)
            tapped = false
        }
        engine.stop()
        if let source { engine.detach(source) }
        source = nil
        converter = nil
        CallAudioSession.hold(false)
        do {
            try AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
        } catch {
            log.error("audio session: \(String(describing: error))")
        }
    }
}
