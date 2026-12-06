import AVFoundation
import os

/// Who owns the audio session's category (docs/95 D2). The stream players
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

/// Room voice's audio I/O (docs/95 D1, D3): one `AVAudioEngine`. With the
/// microphone, the input has voice processing on — Apple's echo canceller,
/// noise suppressor and AGC — and its processed signal, as 48 kHz mono, goes
/// to the core in blocks. Received voice is pulled from the core's mixer by
/// a source node in the same engine, so the echo canceller hears it. Listen
/// only never opens the microphone.
/// The converter's input block runs synchronously inside `convert`.
private final class Once: @unchecked Sendable {
    var fed = false
}

final class CallAudio: @unchecked Sendable {
    private let engine = AVAudioEngine()
    private let watcher: RoomWatcher
    private let log = Logger(subsystem: "fi.ioio.gawk", category: "call-audio")
    private var source: AVAudioSourceNode?
    private var converter: AVAudioConverter?
    private var running = false
    /// 48 kHz mono float: what the core takes and gives.
    static let voiceFormat = AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1)!

    init(watcher: RoomWatcher) {
        self.watcher = watcher
    }

    /// Asks for the microphone; true when allowed.
    static func requestMicrophone() async -> Bool {
        await AVAudioApplication.requestRecordPermission()
    }

    /// Starts the session and the engine. `microphone`: capture too.
    func start(microphone: Bool) throws {
        guard !running else { return }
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
        }
        engine.prepare()
        try engine.start()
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
        running = false
        if converter != nil {
            engine.inputNode.removeTap(onBus: 0)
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
