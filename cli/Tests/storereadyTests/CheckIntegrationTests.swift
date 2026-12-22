import Foundation
import StoreReadyCore
import Testing

/// Brief §7.3: "CLI integration tests that run the built executable on fixtures and assert exit
/// codes, `--fail-on` behaviour, and JSON output." These spawn the real `storeready` binary as a
/// subprocess — a black-box check of the actual CLI contract, on top of the library-level
/// fixture tests in `StoreReadyCoreTests/CoreTests.swift`.

private struct CLIRunResult {
  let exitCode: Int32
  let stdout: Data
  let stderr: Data
}

private func runStoreReady(_ arguments: [String]) throws -> CLIRunResult {
  let process = Process()
  process.executableURL = storeReadyExecutableURL()
  process.arguments = arguments
  let stdoutPipe = Pipe()
  let stderrPipe = Pipe()
  process.standardOutput = stdoutPipe
  process.standardError = stderrPipe
  try process.run()
  let stdoutData = stdoutPipe.fileHandleForReading.readDataToEndOfFile()
  let stderrData = stderrPipe.fileHandleForReading.readDataToEndOfFile()
  process.waitUntilExit()
  return CLIRunResult(exitCode: process.terminationStatus, stdout: stdoutData, stderr: stderrData)
}

/// Mirrors the normalization `scripts/conformance.ts` and `CoreTests.swift` both use: zero out
/// `tool.version` since the two implementations' own version strings aren't required to match.
private func normalized(_ value: JSONValue) -> JSONValue {
  guard case .object(var object) = value else { return value }
  if case .object(var tool)? = object["tool"] {
    tool["version"] = .string("")
    object["tool"] = .object(tool)
  }
  return .object(object)
}

private func loadGoldenEnvelope(_ name: String) -> JSONValue {
  let data = try! Data(contentsOf: goldenURL(name))
  return try! JSONDecoder().decode(JSONValue.self, from: data)
}

private func loadGoldenValue(_ name: String) -> JSONValue {
  guard case .object(let object) = loadGoldenEnvelope(name), let value = object["value"] else {
    fatalError("\(name) is not an \"ok: true\" golden fixture")
  }
  return normalized(value)
}

/// `storeready check --format json` default `--fail-on error`: a `blocked` report (at least one
/// error finding) exits 1; `attention`/`ready` exit 0. Anything that wasn't even analyzable
/// (`ok: false` in the golden) exits 2.
private func expectedExitCode(forGolden name: String) -> Int32 {
  guard case .object(let object) = loadGoldenEnvelope(name), case .bool(let ok)? = object["ok"]
  else { fatalError("\(name) has no \"ok\" field") }
  guard ok, case .object(let value)? = object["value"],
    case .object(let summary)? = value["summary"],
    case .string(let status)? = summary["status"]
  else { return 2 }
  return status == "blocked" ? 1 : 0
}

@Test func checkCommandMatchesGoldenJSONAndExitCodeForEveryFixture() throws {
  let cases = loadGoldenCases()
  #expect(!cases.isEmpty)
  for fixture in cases {
    let result = try runStoreReady([
      "check", fixtureURL(fixture.fixture).path, "--format", "json", "--as-of", fixture.asOf,
    ])
    let expectedExit = expectedExitCode(forGolden: fixture.golden)
    #expect(result.exitCode == expectedExit, "[\(fixture.golden)] exit code")

    if expectedExit == 2 {
      #expect(!result.stderr.isEmpty, "[\(fixture.golden)] expected an error message")
      continue
    }

    let stdout = try JSONDecoder().decode(JSONValue.self, from: result.stdout)
    #expect(
      normalized(stdout) == loadGoldenValue(fixture.golden),
      "[\(fixture.golden)] JSON output mismatch")
  }
}

@Test func checkFailOnNeverAlwaysExitsZeroEvenWhenBlocked() throws {
  let result = try runStoreReady([
    "check", fixtureURL("android-aab-tsdk-low.aab").path, "--format", "json", "--as-of",
    "2026-10-20", "--fail-on", "never",
  ])
  #expect(result.exitCode == 0)
}

@Test func checkExitsTwoForAMissingFile() throws {
  let result = try runStoreReady(["check", "/no/such/file.ipa"])
  #expect(result.exitCode == 2)
  #expect(!result.stderr.isEmpty)
}

@Test func rulesCommandPrintsValidJSON() throws {
  let result = try runStoreReady(["rules", "--format", "json"])
  #expect(result.exitCode == 0)
  let decoded = try JSONDecoder().decode(RulesFile.self, from: result.stdout)
  #expect(!decoded.rules.isEmpty)
}
