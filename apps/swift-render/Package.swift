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
        .executableTarget(name: "owrender", dependencies: ["OmniWidgetUI"]),
        // `swift test`: WidgetState against packages/core/test/fixtures/state/cases.json,
        // the same cases State.ts is tested with.
        .testTarget(name: "OmniWidgetUITests", dependencies: ["OmniWidgetUI"])
    ]
)
