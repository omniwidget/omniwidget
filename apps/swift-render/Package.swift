// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "OmniWidgetUI",
    platforms: [.macOS(.v14)],
    products: [
        .library(name: "OmniWidgetUI", targets: ["OmniWidgetUI"]),
        .executable(name: "owrender", targets: ["owrender"])
    ],
    targets: [
        .target(name: "OmniWidgetUI"),
        .executableTarget(name: "owrender", dependencies: ["OmniWidgetUI"])
    ]
)
