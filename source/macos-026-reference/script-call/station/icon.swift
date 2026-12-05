import AppKit

// Export the canonical Squid Productions red S-over-P monogram without
// redrawing it. Production Desk and Station share this exact artwork.
guard CommandLine.arguments.count == 2 else {
    fatalError("Usage: swift icon.swift <output.png>")
}
let icon = URL(fileURLWithPath: #filePath)
    .deletingLastPathComponent().appendingPathComponent("station.icns")
let reps = NSImage(contentsOf: icon)?.representations.compactMap { $0 as? NSBitmapImageRep } ?? []
guard let largest = reps.max(by: { $0.pixelsWide < $1.pixelsWide }),
      let png = largest.representation(using: .png, properties: [:]) else {
    fatalError("Could not export the canonical Station icon.")
}
try png.write(to: URL(fileURLWithPath: CommandLine.arguments[1]), options: .atomic)
