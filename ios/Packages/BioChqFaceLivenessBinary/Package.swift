// swift-tools-version: 5.9
// The published BioChqFaceLiveness XCFramework (face liveness and face match) from the BioChq
// Nexus, as a Swift package. URL and checksum are from the SDK's release notes
// (tag faceliveness-ios/v<version> in ooru-digital/biochq-verifier-web).
//
// Swift Package Manager logs in to Nexus through ~/.netrc:
//   machine nexus-biochq.credissuer.com login <user> password <password>
import PackageDescription

let package = Package(
    name: "BioChqFaceLivenessBinary",
    platforms: [.iOS(.v15)],
    products: [
        .library(name: "BioChqFaceLiveness", targets: ["BioChqFaceLiveness"]),
    ],
    targets: [
        // io.ooru.biometrics:faceliveness-ios:1.1.0
        .binaryTarget(
            name: "BioChqFaceLiveness",
            url: "https://nexus-biochq.credissuer.com/repository/buildpiper-release/io/ooru/biometrics/faceliveness-ios/1.1.0/faceliveness-ios-1.1.0.zip",
            checksum: "829349fbbc23afe45d21df5d4fe12e57a6fe62c20c1f6e01420b52d72a9ec27f"
        ),
    ]
)
