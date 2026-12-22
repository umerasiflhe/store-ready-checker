import Foundation
import Testing

@testable import StoreReadyCore

private struct GoldenFinding: Decodable {
  let ruleId: String
  let severity: String
}

private struct GoldenReport: Decodable {
  let findings: [GoldenFinding]
}

private struct GoldenEnvelope: Decodable {
  let ok: Bool
  let value: GoldenReport?
}

/// The golden report, or nil for an "ok: false" (error) golden.
private func loadGolden(_ name: String) -> GoldenReport? {
  let url = repoRoot().appendingPathComponent("fixtures/expected/\(name).json")
  let data = try! Data(contentsOf: url)
  let envelope = try! JSONDecoder().decode(GoldenEnvelope.self, from: data)
  return envelope.value
}

private func loadRulesFile() -> RulesFile {
  let json = loadRulesJSON("rules.json")
  let data = try! JSONEncoder().encode(json)
  return try! JSONDecoder().decode(RulesFile.self, from: data)
}

/// Runs every Android case in `fixtures/cases.json` with an "ok: true" golden (including both sides of the
/// 2027-02-01 16K-severity boundary, using the same fixture at two different `asOf` dates) through
/// `analyzeAndroidBundle` + `evaluateAndroidRules` and checks the resulting (ruleId, severity)
/// pairs exactly match the golden's findings.
@Test func allAndroidFixturesProduceTheExpectedFindings() throws {
  let rulesFile = loadRulesFile()

  for testCase in loadGoldenCases() where testCase.isAndroid {
    guard let golden = loadGolden(testCase.golden) else { continue }
    let kind: AndroidInputKind = testCase.fixture.hasSuffix(".aab") ? .aab : .apk
    guard
      case .success(let archive) = ZipArchive.open(
        url: fixtureURL(testCase.fixture)
      )
    else {
      Issue.record("[\(testCase.golden)] expected the fixture to open")
      continue
    }
    guard case .success(let facts) = analyzeAndroidBundle(archive, kind: kind) else {
      Issue.record("[\(testCase.golden)] expected facts to be extracted")
      continue
    }
    let findings = sortFindings(evaluateAndroidRules(facts, rulesFile, testCase.asOf))
    let actualPairs = findings.map { "\($0.ruleId):\($0.severity.rawValue)" }
    let expectedPairs = golden.findings.map { "\($0.ruleId):\($0.severity)" }
    #expect(actualPairs == expectedPairs, "[\(testCase.golden)] findings mismatch")
  }
}

private func factsWithTarget(_ target: Int, usesFeatures: [String] = []) -> AndroidFacts {
  let manifest = ManifestFacts(
    packageName: "com.example.app",
    versionCode: 1,
    versionName: "1.0",
    minSdkVersion: 24,
    targetSdkVersion: .released(target),
    targetSdkAssumed: false,
    usesFeatures: usesFeatures
  )
  return AndroidFacts(
    kind: .aab,
    modules: [ModuleFacts(name: "base", manifest: manifest)],
    nativeLibs: NativeLibsFacts(libraries: []),
    bundleConfig: nil
  )
}

private func tsdk002Findings(
  _ facts: AndroidFacts,
  _ options: AndroidRuleCheckOptions? = nil
) -> [Finding] {
  evaluateAndroidRules(facts, loadRulesFile(), "2026-10-20", options)
    .filter { $0.ruleId == "AND-TSDK-002" }
}

/// Mirrors the TS `AND-TSDK-002` per-form-factor cases in `android.test.ts`.
@Test(arguments: [
  ("phone_tablet", [String](), 35),
  ("wear", ["android.hardware.type.watch"], 34),
  ("tv", ["android.software.leanback"], 34),
  ("automotive", ["android.hardware.type.automotive"], 32),
])
func andTsdk002UsesTheFormFactorMinimum(
  formFactor: String,
  usesFeatures: [String],
  required: Int
) {
  #expect(tsdk002Findings(factsWithTarget(required, usesFeatures: usesFeatures)).isEmpty)
  let found = tsdk002Findings(factsWithTarget(required - 1, usesFeatures: usesFeatures))
  #expect(found.count == 1)
  #expect(found.first?.severity == .warning)
  #expect(found.first?.evidence["formFactor"] == .string(formFactor))
  #expect(found.first?.evidence["required"] == .number(Double(required)))
}

@Test func andTsdk002PrefersAnExplicitFormFactorOverride() {
  // Inferred phone/tablet needs 35; overridden to automotive, 33 is enough.
  let facts = factsWithTarget(33)
  #expect(tsdk002Findings(facts).count == 1)
  #expect(tsdk002Findings(facts, AndroidRuleCheckOptions(formFactorOverride: .automotive)).isEmpty)
}

private func sixteenK001Severities(
  _ facts: AndroidFacts,
  _ asOf: String,
  _ options: AndroidRuleCheckOptions? = nil
) -> [Severity] {
  evaluateAndroidRules(facts, loadRulesFile(), asOf, options)
    .filter { $0.ruleId == "AND-16K-001" }
    .map(\.severity)
}

private func misalignedApp(targeting target: Int, usesFeatures: [String]) -> AndroidFacts {
  let base = factsWithTarget(target, usesFeatures: usesFeatures)
  let lib = NativeLibFacts(
    path: "lib/arm64-v8a/libfoo.so",
    abi: "arm64-v8a",
    elf: ElfFacts(programHeaders: [
      ProgramHeader(pType: ptLoad, pVAddr: 0, pMemSz: 0x1000, pAlign: 4096)
    ]),
    stored: nil,
    zipDataOffset: nil
  )
  return AndroidFacts(
    kind: base.kind,
    modules: base.modules,
    nativeLibs: NativeLibsFacts(libraries: [lib]),
    bundleConfig: nil
  )
}

/// Mirrors the TS "16 KB rules for TV and Wear OS apps and targetSdkVersion 35" cases: the TV and
/// Wear OS dates only bring the deadline forward for apps targeting API 35+.
@Test func sixteenKTvAndWearDatesNeedTargetSdk35() {
  let tv34 = misalignedApp(targeting: 34, usesFeatures: ["android.software.leanback"])
  let wear34 = misalignedApp(targeting: 34, usesFeatures: ["android.hardware.type.watch"])
  let phone34 = misalignedApp(targeting: 34, usesFeatures: [])
  for date in ["2026-07-31", "2026-08-01", "2026-09-15", "2027-03-01"] {
    #expect(sixteenK001Severities(tv34, date).isEmpty)
    #expect(sixteenK001Severities(wear34, date).isEmpty)
    #expect(sixteenK001Severities(phone34, date).isEmpty)
  }
  #expect(
    sixteenK001Severities(phone34, "2026-08-01", AndroidRuleCheckOptions(formFactorOverride: .tv))
      .isEmpty)

  let tv35 = misalignedApp(targeting: 35, usesFeatures: ["android.software.leanback"])
  #expect(sixteenK001Severities(tv35, "2026-07-31") == [.warning])
  #expect(sixteenK001Severities(tv35, "2026-08-01") == [.error])
}
