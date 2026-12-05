import AppKit

let size = NSSize(width: 1024, height: 1024)
let image = NSImage(size: size)
image.lockFocus()
let frame = NSRect(x: 80, y: 80, width: 864, height: 864)
NSColor(srgbRed: 0.62, green: 0.075, blue: 0.20, alpha: 1).setFill()
NSBezierPath(roundedRect: frame, xRadius: 196, yRadius: 196).fill()

let station = "PS" as NSString
let caption = NSAttributedString(string: station as String, attributes: [
    .font: NSFont(name: "Futura-Bold", size: 344) ?? NSFont.systemFont(ofSize: 344, weight: .bold),
    .foregroundColor: NSColor.white,
    .kern: -16
])
let text = caption.size()
caption.draw(at: NSPoint(x: (size.width - text.width) / 2, y: (size.height - text.height) / 2))
image.unlockFocus()

guard CommandLine.arguments.count == 2,
      let tiff = image.tiffRepresentation,
      let bitmap = NSBitmapImageRep(data: tiff),
      let png = bitmap.representation(using: .png, properties: [:]) else {
    fatalError("Specify the icon PNG output path.")
}
try png.write(to: URL(fileURLWithPath: CommandLine.arguments[1]), options: .atomic)
