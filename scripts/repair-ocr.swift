import Foundation
import ImageIO
import Vision

struct Word: Encodable {
    let text: String
    let x, y, w, h: CGFloat
    let confidence: Float

    init?(_ text: String, box: CGRect, confidence: Float) {
        let clipped = box.standardized.intersection(CGRect(x: 0, y: 0, width: 1, height: 1))
        guard !clipped.isNull, !clipped.isEmpty, confidence.isFinite else { return nil }
        self.text = text
        x = clipped.minX
        y = 1 - clipped.maxY  // Vision uses a bottom-left origin.
        w = clipped.width
        h = clipped.height
        self.confidence = min(1, max(0, confidence))
    }
}

func readImage() -> CGImage {
    let limit = 8 * 1024 * 1024
    let bytes = FileHandle.standardInput.readData(ofLength: limit + 1)
    guard bytes.count <= limit else { exit(66) }
    let types = ["image/png": "public.png", "image/jpeg": "public.jpeg"]
    guard CommandLine.arguments.count == 2, let type = types[CommandLine.arguments[1]],
          let source = CGImageSourceCreateWithData(bytes as CFData, nil),
          CGImageSourceGetType(source) as String? == type,
          CGImageSourceGetCount(source) == 1,
          let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = properties[kCGImagePropertyPixelWidth] as? Int,
          let height = properties[kCGImagePropertyPixelHeight] as? Int,
          width > 0, height > 0 else { exit(65) }

    // Check dimensions before expanding even a very small compressed file.
    guard width <= 8192, height <= 8192, width * height <= 16_777_216 else { exit(66) }
    let options = [kCGImageSourceShouldCacheImmediately: true] as CFDictionary
    guard CGImageSourceGetStatus(source) == .statusComplete,
          let image = CGImageSourceCreateImageAtIndex(source, 0, options),
          CGImageSourceGetStatusAtIndex(source, 0) == .statusComplete else { exit(65) }
    return image
}

func words(in observation: VNRecognizedTextObservation) -> [Word] {
    guard let candidate = observation.topCandidates(1).first else { return [] }
    let text = candidate.string.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty else { return [] }
    let tokens = candidate.string.split(whereSeparator: \.isWhitespace)
    let line = Word(text, box: observation.boundingBox, confidence: candidate.confidence)
    guard tokens.count > 1 else { return [line].compactMap { $0 } }
    var result = [Word]()
    for token in tokens {
        guard let region = try? candidate.boundingBox(for: token.startIndex..<token.endIndex),
              let word = Word(String(token), box: region.boundingBox, confidence: candidate.confidence)
        else {
            // Some Vision revisions supply only the observation's full text box.
            return [line].compactMap { $0 }
        }
        result.append(word)
    }
    return result
}

let image = readImage()
let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.usesLanguageCorrection = false

do {
    let supported: [String]
    if #available(macOS 12, *) {
        supported = try request.supportedRecognitionLanguages()
    } else {
        supported = try VNRecognizeTextRequest.supportedRecognitionLanguages(for: .accurate, revision: request.revision)
    }
    guard supported.contains("zh-Hans"), supported.contains("en-US") else { exit(69) }
    request.recognitionLanguages = ["zh-Hans", "en-US", "zh-Hant"].filter(supported.contains)
    try VNImageRequestHandler(cgImage: image, orientation: .up).perform([request])
    var result = [Word]()
    for observation in request.results ?? [] {
        result.append(contentsOf: words(in: observation))
        guard result.count <= 4096 else { exit(67) }
    }
    let output = try JSONEncoder().encode(["words": result])
    guard output.count <= 1024 * 1024 else { exit(67) }
    FileHandle.standardOutput.write(output)
} catch {
    exit(69)
}
