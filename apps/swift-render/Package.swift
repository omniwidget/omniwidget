// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "OmniWidgetUI",
    // OmniWidgetUI also builds for iOS (apps/ios); owrender is macOS-only and
    // compiles to a stub elsewhere.
    platforms: [.macOS(.v14), .iOS(.v18)],
    products: [
        .library(name: "OmniWidgetUI", targets: ["OmniWidgetUI"]),
        .executable(name: "owrender", targets: ["owrender"])
    ],
    targets: [
        .target(name: "OmniWidgetUI"),
        .executableTarget(name: "owrender", dependencies: ["OmniWidgetUI"])
    ]
)
