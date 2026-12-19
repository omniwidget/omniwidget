#!/usr/bin/env swift
import AppKit
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

// Resolve repository root relative to this script's location.
let cwd = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
let scriptURL = URL(fileURLWithPath: #filePath, relativeTo: cwd).standardizedFileURL
let repoRoot = scriptURL.deletingLastPathComponent().deletingLastPathComponent()

let srgb = CGColorSpace(name: CGColorSpace.sRGB)!

func rgba(_ hex: UInt32, alpha: CGFloat = 1.0) -> CGColor {
    let r = CGFloat((hex >> 16) & 0xFF) / 255.0
    let g = CGFloat((hex >> 8) & 0xFF) / 255.0
    let b = CGFloat(hex & 0xFF) / 255.0
    return CGColor(colorSpace: srgb, components: [r, g, b, alpha])!
}

func squirclePath(in rect: CGRect, radius: CGFloat) -> CGPath {
    // Apple HIG continuous rounded rect approximation via NSBezierPath
    let path = CGMutablePath()
    let r = min(radius, min(rect.width, rect.height) / 2)
    path.addRoundedRect(in: rect, cornerWidth: r, cornerHeight: r)
    return path
}

func drawArtwork(in ctx: CGContext, rect: CGRect) {
    ctx.saveGState()

    // 1. Dusk-to-horizon vertical gradient (#161e36 -> #343b60 -> #8c6f87 -> #f08a62)
    let gradientColors = [
        rgba(0x161E36),
        rgba(0x343B60),
        rgba(0x8C6F87),
        rgba(0xF08A62),
    ] as CFArray
    let locations: [CGFloat] = [0.0, 0.34, 0.70, 1.0]
    if let gradient = CGGradient(colorsSpace: srgb, colors: gradientColors, locations: locations) {
        ctx.drawLinearGradient(
            gradient,
            start: CGPoint(x: rect.midX, y: rect.maxY),
            end: CGPoint(x: rect.midX, y: rect.minY),
            options: [.drawsBeforeStartLocation, .drawsAfterEndLocation]
        )
    }

    // 2. Subtle glowing warm horizon arc near the bottom
    let glowCenter = CGPoint(x: rect.midX, y: rect.minY + rect.height * 0.10)
    let glowColors = [
        rgba(0xFFD6AD, alpha: 0.42),
        rgba(0xF59F76, alpha: 0.16),
        rgba(0xF08A62, alpha: 0.0),
    ] as CFArray
    if let glow = CGGradient(colorsSpace: srgb, colors: glowColors, locations: [0.0, 0.45, 1.0]) {
        ctx.drawRadialGradient(
            glow,
            startCenter: glowCenter,
            startRadius: 0,
            endCenter: glowCenter,
            endRadius: rect.width * 0.62,
            options: []
        )
    }

    // Subtle horizon arc line
    let horizonRadius = rect.width * 0.72
    let horizonCenter = CGPoint(x: rect.midX, y: rect.minY - horizonRadius * 0.72)
    ctx.saveGState()
    ctx.setStrokeColor(rgba(0xFFE5C8, alpha: 0.28))
    ctx.setLineWidth(max(1.0, rect.width * 0.008))
    ctx.addArc(
        center: horizonCenter,
        radius: horizonRadius,
        startAngle: .pi * 0.18,
        endAngle: .pi * 0.82,
        clockwise: false
    )
    ctx.strokePath()
    ctx.restoreGState()

    // 3. Asymmetric frosted bento widget cards (1 large left, 2 stacked right)
    let pad = rect.width * 0.175
    let bento = rect.insetBy(dx: pad, dy: pad)
    let gap = bento.width * 0.085
    let leftW = (bento.width - gap) * 0.52
    let rightW = bento.width - gap - leftW
    let cardRadius = bento.width * 0.145
    let borderW = max(0.75, rect.width * 0.009)

    let leftCard = CGRect(x: bento.minX, y: bento.minY, width: leftW, height: bento.height)
    let smallH = (bento.height - gap) * 0.5
    let topRightCard = CGRect(x: bento.minX + leftW + gap, y: bento.minY + smallH + gap, width: rightW, height: smallH)
    let bottomRightCard = CGRect(x: bento.minX + leftW + gap, y: bento.minY, width: rightW, height: smallH)

    func drawFrostedCard(_ cardRect: CGRect) {
        let p = squirclePath(in: cardRect, radius: cardRadius)
        ctx.saveGState()
        ctx.addPath(p)
        ctx.setFillColor(rgba(0xFFFFFF, alpha: 0.21))
        ctx.fillPath()

        ctx.addPath(p)
        ctx.setStrokeColor(rgba(0xFFFFFF, alpha: 0.42))
        ctx.setLineWidth(borderW)
        ctx.strokePath()
        ctx.restoreGState()
    }

    drawFrostedCard(leftCard)
    drawFrostedCard(topRightCard)
    drawFrostedCard(bottomRightCard)

    // Left card content: crisp gauge arc + indicator pill
    let gaugeCenter = CGPoint(x: leftCard.midX, y: leftCard.midY + leftCard.height * 0.06)
    let gaugeRadius = leftCard.width * 0.30
    let gaugeLineW = max(1.5, rect.width * 0.026)

    // Gauge track (240 deg open at bottom: from 210 deg to -30 deg in CG coords)
    let startAngle = CGFloat.pi * 1.18
    let endAngle = -CGFloat.pi * 0.18
    let activeEnd = CGFloat.pi * 0.32

    ctx.saveGState()
    ctx.setLineCap(.round)
    ctx.setLineWidth(gaugeLineW)

    ctx.setStrokeColor(rgba(0xFFFFFF, alpha: 0.26))
    ctx.addArc(center: gaugeCenter, radius: gaugeRadius, startAngle: startAngle, endAngle: endAngle, clockwise: true)
    ctx.strokePath()

    ctx.setStrokeColor(rgba(0xFFFFFF, alpha: 0.94))
    ctx.addArc(center: gaugeCenter, radius: gaugeRadius, startAngle: startAngle, endAngle: activeEnd, clockwise: true)
    ctx.strokePath()

    // Small pill below gauge
    let pillW = leftCard.width * 0.46
    let pillH = max(1.5, rect.width * 0.022)
    let pillRect = CGRect(
        x: leftCard.midX - pillW / 2,
        y: leftCard.minY + leftCard.height * 0.20,
        width: pillW,
        height: pillH
    )
    ctx.addPath(squirclePath(in: pillRect, radius: pillH / 2))
    ctx.setFillColor(rgba(0xFFFFFF, alpha: 0.72))
    ctx.fillPath()
    ctx.restoreGState()

    // Top-right card content: two clean horizontal bars
    let trPad = topRightCard.width * 0.20
    let barH = max(1.5, rect.width * 0.022)
    let bar1 = CGRect(
        x: topRightCard.minX + trPad,
        y: topRightCard.midY + barH * 0.65,
        width: topRightCard.width - trPad * 2,
        height: barH
    )
    let bar2 = CGRect(
        x: topRightCard.minX + trPad,
        y: topRightCard.midY - barH * 1.45,
        width: (topRightCard.width - trPad * 2) * 0.62,
        height: barH
    )
    ctx.addPath(squirclePath(in: bar1, radius: barH / 2))
    ctx.setFillColor(rgba(0xFFFFFF, alpha: 0.88))
    ctx.fillPath()
    ctx.addPath(squirclePath(in: bar2, radius: barH / 2))
    ctx.setFillColor(rgba(0xFFFFFF, alpha: 0.52))
    ctx.fillPath()

    // Bottom-right card content: 3 ascending mini bars
    let brPadX = bottomRightCard.width * 0.22
    let brPadY = bottomRightCard.height * 0.24
    let innerW = bottomRightCard.width - brPadX * 2
    let innerH = bottomRightCard.height - brPadY * 2
    let colGap = innerW * 0.16
    let colW = (innerW - colGap * 2) / 3.0
    let heights: [CGFloat] = [0.46, 0.78, 1.0]
    let alphas: [CGFloat] = [0.55, 0.78, 0.94]
    for idx in 0..<3 {
        let h = max(2.0, innerH * heights[idx])
        let colRect = CGRect(
            x: bottomRightCard.minX + brPadX + CGFloat(idx) * (colW + colGap),
            y: bottomRightCard.minY + brPadY,
            width: colW,
            height: h
        )
        ctx.addPath(squirclePath(in: colRect, radius: colW / 2))
        ctx.setFillColor(rgba(0xFFFFFF, alpha: alphas[idx]))
        ctx.fillPath()
    }

    ctx.restoreGState()
}

func writePNG(_ image: CGImage, to url: URL) throws {
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    guard let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil) else {
        fatalError("Failed to create CGImageDestination for \(url.path)")
    }
    CGImageDestinationAddImage(dest, image, nil)
    if !CGImageDestinationFinalize(dest) {
        fatalError("Failed to finalize PNG at \(url.path)")
    }
}

func renderMacIcon(pixelSize: Int) -> CGImage {
    let size = CGFloat(pixelSize)
    guard let ctx = CGContext(
        data: nil,
        width: pixelSize,
        height: pixelSize,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: srgb,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else {
        fatalError("Failed to create macOS CGContext")
    }

    let canvas = CGRect(x: 0, y: 0, width: size, height: size)
    ctx.clear(canvas)

    // Standard Apple HIG ~10% inset squircle with subtle drop shadow
    let inset = size * 0.10
    let iconRect = canvas.insetBy(dx: inset, dy: inset)
    let cornerRadius = iconRect.width * 0.2237
    let clipPath = squirclePath(in: iconRect, radius: cornerRadius)

    // Drop shadow
    ctx.saveGState()
    ctx.setShadow(
        offset: CGSize(width: 0, height: -size * 0.018),
        blur: size * 0.032,
        color: rgba(0x000000, alpha: 0.34)
    )
    ctx.addPath(clipPath)
    ctx.setFillColor(rgba(0x161E36))
    ctx.fillPath()
    ctx.restoreGState()

    // Clipped icon artwork
    ctx.saveGState()
    ctx.addPath(clipPath)
    ctx.clip()
    drawArtwork(in: ctx, rect: iconRect)

    // Subtle top-edge inner highlight
    ctx.addPath(clipPath)
    ctx.setStrokeColor(rgba(0xFFFFFF, alpha: 0.18))
    ctx.setLineWidth(max(1.0, size * 0.004))
    ctx.strokePath()
    ctx.restoreGState()

    return ctx.makeImage()!
}

func renderIOSIcon(pixelSize: Int = 1024) -> CGImage {
    let size = CGFloat(pixelSize)
    // Opaque RGB bitmap without alpha channel (CGImageAlphaInfo.noneSkipLast).
    guard let ctx = CGContext(
        data: nil,
        width: pixelSize,
        height: pixelSize,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: srgb,
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    ) else {
        fatalError("Failed to create iOS CGContext")
    }
    let canvas = CGRect(x: 0, y: 0, width: size, height: size)
    ctx.setFillColor(rgba(0x161E36))
    ctx.fill(canvas)
    drawArtwork(in: ctx, rect: canvas)
    return ctx.makeImage()!
}

func writeJSON(_ object: Any, to url: URL) throws {
    try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
    let data = try JSONSerialization.data(withJSONObject: object, options: [.prettyPrinted, .sortedKeys])
    var text = String(data: data, encoding: .utf8)!
    if !text.hasSuffix("\n") { text.append("\n") }
    try text.write(to: url, atomically: true, encoding: .utf8)
}

// MARK: - macOS Assets.xcassets

let macAssetsDir = repoRoot.appendingPathComponent("apps/macos/App/Assets.xcassets")
let macIconSetDir = macAssetsDir.appendingPathComponent("AppIcon.appiconset")

try writeJSON([
    "info": ["author": "xcode", "version": 1]
], to: macAssetsDir.appendingPathComponent("Contents.json"))

let macSpecs: [(size: String, scale: String, filename: String, pixels: Int)] = [
    ("16x16", "1x", "icon_16x16.png", 16),
    ("16x16", "2x", "icon_16x16@2x.png", 32),
    ("32x32", "1x", "icon_32x32.png", 32),
    ("32x32", "2x", "icon_32x32@2x.png", 64),
    ("128x128", "1x", "icon_128x128.png", 128),
    ("128x128", "2x", "icon_128x128@2x.png", 256),
    ("256x256", "1x", "icon_256x256.png", 256),
    ("256x256", "2x", "icon_256x256@2x.png", 512),
    ("512x512", "1x", "icon_512x512.png", 512),
    ("512x512", "2x", "icon_512x512@2x.png", 1024),
]

for spec in macSpecs {
    let img = renderMacIcon(pixelSize: spec.pixels)
    try writePNG(img, to: macIconSetDir.appendingPathComponent(spec.filename))
}

let macImagesJSON: [[String: Any]] = macSpecs.map { spec in
    [
        "filename": spec.filename,
        "idiom": "mac",
        "scale": spec.scale,
        "size": spec.size,
    ]
}

try writeJSON([
    "images": macImagesJSON,
    "info": ["author": "xcode", "version": 1],
], to: macIconSetDir.appendingPathComponent("Contents.json"))

// MARK: - iOS Assets.xcassets

let iosAssetsDir = repoRoot.appendingPathComponent("apps/ios/App/Assets.xcassets")
let iosIconSetDir = iosAssetsDir.appendingPathComponent("AppIcon.appiconset")

try writeJSON([
    "info": ["author": "xcode", "version": 1]
], to: iosAssetsDir.appendingPathComponent("Contents.json"))

let iosImage = renderIOSIcon(pixelSize: 1024)
try writePNG(iosImage, to: iosIconSetDir.appendingPathComponent("AppIcon-1024.png"))

try writeJSON([
    "images": [
        [
            "filename": "AppIcon-1024.png",
            "idiom": "universal",
            "platform": "ios",
            "size": "1024x1024",
        ]
    ],
    "info": ["author": "xcode", "version": 1],
], to: iosIconSetDir.appendingPathComponent("Contents.json"))

print("Generated macOS and iOS AppIcon asset catalogs.")
