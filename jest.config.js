export default {
  testEnvironment: "node",
  testMatch: ["**/test/**/*.test.js"],
  collectCoverageFrom: ["src/**/*.js", "!src/cli.js"],
  coverageDirectory: "coverage",
  // babel instrumentation reports 0% on native ESM; v8 measures it
  coverageProvider: "v8",
  coverageReporters: ["text", "json-summary", "lcov"],
  coverageThreshold: {
    global: { statements: 98, branches: 94, functions: 100, lines: 98 },
  },
  transform: {},
};
