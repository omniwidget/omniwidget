// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "OmniWidgetCompanion",
    platforms: [.macOS(.v14)],
    products: [
        .executable(name: "omniwidget-companion", targets: ["OmniWidgetCompanion"])
    ],
    dependencies: [
        .package(path: "../swift-render")
    ],
    targets: [
        .executableTarget(
            name: "OmniWidgetCompanion",
            dependencies: [.product(name: "OmniWidgetUI", package: "swift-render")],
            swiftSettings: [.swiftLanguageMode(.v5)]
        )
    ]
)
