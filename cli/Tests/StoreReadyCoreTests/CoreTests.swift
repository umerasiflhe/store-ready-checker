import Foundation
import Testing

@testable import StoreReadyCore

private func loadRulesFile() -> RulesFile {
  let json = loadRulesJSON("rules.json")
  let data = try! JSONEncoder().encode(json)
  return try! JSONDecoder().decode(RulesFile.self, from: data)
}

private func loadIosSeeds() -> IosCheckSeeds {
  guard case .success(let listedSdks) = parseListedSdksSeed(loadRulesJSON("apple-listed-sdks.json"))
  else { fatalError("expected the listed-sdks seed to parse") }
  guard
    case .success(let requiredReasonApis) = parseRequiredReasonSeed(
      loadRulesJSON("apple-required-reason-apis.json")
    )
  else { fatalError("expected the required-reason seed to parse") }
  return IosCheckSeeds(listedSdks: listedSdks, requiredReasonApis: requiredReasonApis)
}

/// Normalizes a parsed-JSON report by zeroing `tool.version` — the same normalization brief
/// §7.4 specifies for `scripts/conformance.ts` (both implementations' own version strings will
/// legitimately differ).
private func normalized(_ value: JSONValue) -> JSONValue {
  guard case .object(var object) = value else { return value }
  if case .object(var tool)? = object["tool"] {
    tool["version"] = .string("")
    object["tool"] = .object(tool)
  }
  return .object(object)
}

private func loadGoldenValue(_ name: String) -> JSONValue {
  let url = repoRoot().appendingPathComponent("fixtures/expected/\(name).json")
  let data = try! Data(contentsOf: url)
  let envelope = try! JSONDecoder().decode(JSONValue.self, from: data)
  guard case .object(let object) = envelope, let value = object["value"] else {
    fatalError("\(name) is not an \"ok: true\" golden fixture")
  }
  return normalized(value)
}

private func asJSONValue(_ report: Report) -> JSONValue {
  let data = try! JSONEncoder().encode(report)
  return normalized(try! JSONDecoder().decode(JSONValue.self, from: data))
}

private func loadGoldenEnvelope(_ name: String) -> [String: JSONValue] {
  let url = repoRoot().appendingPathComponent("fixtures/expected/\(name).json")
  let data = try! Data(contentsOf: url)
  guard case .object(let object) = try! JSONDecoder().decode(JSONValue.self, from: data) else {
    fatalError("\(name) is not a golden envelope")
  }
  return object
}

/// Every case in `fixtures/cases.json`: a successful analysis must equal the golden report
/// exactly (tool version aside), and a failure must carry the golden's error code. The error
/// message is not compared: it is TS-authored wording, and `scripts/conformance.ts` likewise
/// checks only the CLI's exit code for failures.
@Test func analyzeMatchesTheGoldenForEveryCase() throws {
  let rulesFile = loadRulesFile()
  let seeds = loadIosSeeds()
  let cases = loadGoldenCases()
  #expect(!cases.isEmpty)

  for testCase in cases {
    let url = fixtureURL(testCase.fixture)
    let result: Result<Report, ParseError>
    if testCase.isIos {
      result = analyzeIpa(
        url: url,
        options: AnalyzeIpaOptions(
          fileName: testCase.fixture,
          asOf: testCase.asOf,
          toolVersion: ToolInfo.version,
          rules: rulesFile,
          requiredReasonApis: seeds.requiredReasonApis,
          listedSdks: seeds.listedSdks
        )
      )
    } else {
      let options = AnalyzeAndroidOptions(
        fileName: testCase.fixture,
        asOf: testCase.asOf,
        toolVersion: ToolInfo.version,
        rules: rulesFile
      )
      result =
        testCase.fixture.hasSuffix(".aab")
        ? analyzeAab(url: url, options: options) : analyzeApk(url: url, options: options)
    }

    let golden = loadGoldenEnvelope(testCase.golden)
    switch result {
    case .success(let report):
      guard let value = golden["value"] else {
        Issue.record("[\(testCase.golden)] analysis succeeded but the golden expects an error")
        continue
      }
      #expect(
        asJSONValue(report) == normalized(value), "[\(testCase.golden)] full report mismatch")
    case .failure(let error):
      guard case .object(let expectedError)? = golden["error"] else {
        Issue.record(
          "[\(testCase.golden)] analysis failed (\(error.code)) but the golden is a report")
        continue
      }
      #expect(
        expectedError["code"] == .string(error.code), "[\(testCase.golden)] error code mismatch")
    }
  }
}

@Test func analyzeAabMatchesBothSidesOfThe16KBoundary() throws {
  let rulesFile = loadRulesFile()
  let before = analyzeAab(
    url: fixtureURL("android-aab-16k-load-misaligned.aab"),
    options: AnalyzeAndroidOptions(
      fileName: "android-aab-16k-load-misaligned.aab",
      asOf: "2026-10-20",
      toolVersion: ToolInfo.version,
      rules: rulesFile
    )
  )
  guard case .success(let beforeReport) = before else {
    Issue.record("expected analyzeAab to succeed")
    return
  }
  #expect(
    asJSONValue(beforeReport) == loadGoldenValue("android-aab-16k-load-misaligned-warning")
  )

  let after = analyzeAab(
    url: fixtureURL("android-aab-16k-load-misaligned.aab"),
    options: AnalyzeAndroidOptions(
      fileName: "android-aab-16k-load-misaligned.aab",
      asOf: "2027-02-01",
      toolVersion: ToolInfo.version,
      rules: rulesFile
    )
  )
  guard case .success(let afterReport) = after else {
    Issue.record("expected analyzeAab to succeed")
    return
  }
  #expect(asJSONValue(afterReport) == loadGoldenValue("android-aab-16k-load-misaligned-error"))
}

@Test func analyzeIpaFailsWithTypedErrorsForBadInput() {
  let seeds = loadIosSeeds()
  let rulesFile = loadRulesFile()
  let options = AnalyzeIpaOptions(
    fileName: "x.ipa",
    asOf: "2026-10-20",
    toolVersion: ToolInfo.version,
    rules: rulesFile,
    requiredReasonApis: seeds.requiredReasonApis,
    listedSdks: seeds.listedSdks
  )

  let notAZip = analyzeIpa(url: fixtureURL("ios-not-a-zip.ipa"), options: options)
  guard case .failure(let notAZipError) = notAZip else {
    Issue.record("expected a failure")
    return
  }
  #expect(notAZipError.code == "NOT_A_ZIP")

  let noPayload = analyzeIpa(url: fixtureURL("ios-no-payload.ipa"), options: options)
  guard case .failure(let noPayloadError) = noPayload else {
    Issue.record("expected a failure")
    return
  }
  #expect(noPayloadError.code == "NO_PAYLOAD")
}

@Test func detectKindUsesExtensionFirst() {
  #expect(detectKind(fileName: "MyApp.IPA", entries: []) == .ipa)
  #expect(detectKind(fileName: "app.aab", entries: []) == .aab)
  #expect(detectKind(fileName: "app.apk", entries: []) == .apk)
}

@Test func detectKindPeeksEntriesWhenExtensionIsMissing() {
  let ipaEntries = [
    ZipEntry(
      filename: "Payload/MyApp.app/Info.plist", isDirectory: false, compressedSize: 0,
      uncompressedSize: 0, localHeaderOffset: 0)
  ]
  #expect(detectKind(fileName: "upload.bin", entries: ipaEntries) == .ipa)

  let aabEntries = [
    ZipEntry(
      filename: "base/manifest/AndroidManifest.xml", isDirectory: false, compressedSize: 0,
      uncompressedSize: 0, localHeaderOffset: 0)
  ]
  #expect(detectKind(fileName: "upload.bin", entries: aabEntries) == .aab)

  let apkEntries = [
    ZipEntry(
      filename: "AndroidManifest.xml", isDirectory: false, compressedSize: 0, uncompressedSize: 0,
      localHeaderOffset: 0)
  ]
  #expect(detectKind(fileName: "upload.bin", entries: apkEntries) == .apk)

  #expect(
    detectKind(
      fileName: "readme.txt",
      entries: [
        .init(
          filename: "README.md", isDirectory: false, compressedSize: 0, uncompressedSize: 0,
          localHeaderOffset: 0)
      ]) == nil)
}
