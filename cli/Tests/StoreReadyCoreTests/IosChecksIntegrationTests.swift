import Foundation
import Testing

@testable import StoreReadyCore

private struct GoldenFinding: Decodable {
  let ruleId: String
  let severity: String
}

private struct GoldenReport: Decodable {
  let summary: GoldenSummary
  let findings: [GoldenFinding]
}

private struct GoldenSummary: Decodable {
  let status: String
}

private struct GoldenEnvelope: Decodable {
  let ok: Bool
  let value: GoldenReport?
}

/// The golden report, or nil for an "ok: false" (error) golden.
private func loadGolden(_ name: String) -> GoldenReport? {
  let url = repoRoot().appendingPathComponent("fixtures/expected/\(name).json")
  let data = try! Data(contentsOf: url)
  return try! JSONDecoder().decode(GoldenEnvelope.self, from: data).value
}

private func loadRulesFile() -> RulesFile {
  let json = loadRulesJSON("rules.json")
  let data = try! JSONEncoder().encode(json)
  return try! JSONDecoder().decode(RulesFile.self, from: data)
}

private func loadSeeds() -> IosCheckSeeds {
  guard case .success(let listedSdks) = parseListedSdksSeed(loadRulesJSON("apple-listed-sdks.json"))
  else { fatalError("expected the listed-sdks seed to parse") }
  guard
    case .success(let requiredReasonApis) = parseRequiredReasonSeed(
      loadRulesJSON("apple-required-reason-apis.json")
    )
  else { fatalError("expected the required-reason seed to parse") }
  return IosCheckSeeds(listedSdks: listedSdks, requiredReasonApis: requiredReasonApis)
}

/// Runs every iOS case in `fixtures/cases.json` with an "ok: true" golden through `analyzeIosBundles` +
/// `evaluateIosRules` and checks the resulting (ruleId, severity) pairs exactly match the
/// golden's findings — the same oracle `fixtures/expected/*.json` is for the TS implementation,
/// giving broad parity confidence well before the CLI itself exists (Phase G does the full
/// byte-for-byte JSON comparison once it does).
@Test func allIosFixturesProduceTheExpectedFindings() throws {
  let rulesFile = loadRulesFile()
  let seeds = loadSeeds()

  for testCase in loadGoldenCases() where testCase.isIos {
    guard let golden = loadGolden(testCase.golden) else { continue }
    let name = testCase.golden
    guard case .success(let archive) = ZipArchive.open(url: fixtureURL(testCase.fixture)) else {
      Issue.record("[\(name)] expected the fixture to open")
      continue
    }
    guard case .success(let facts) = analyzeIosBundles(archive, seed: seeds.requiredReasonApis)
    else {
      Issue.record("[\(name)] expected facts to be extracted")
      continue
    }
    let findings = sortFindings(evaluateIosRules(facts, rulesFile, testCase.asOf, seeds))
    let actualPairs = findings.map { "\($0.ruleId):\($0.severity.rawValue)" }
    let expectedPairs = golden.findings.map { "\($0.ruleId):\($0.severity)" }
    #expect(actualPairs == expectedPairs, "[\(name)] findings mismatch")
  }
}
