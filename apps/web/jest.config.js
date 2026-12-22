/**
 * Unit tests for web-side logic that has no DOM dependency (e.g. the blog
 * editor's schema vs the content allowlist). Components aren't tested here.
 */
module.exports = {
  testEnvironment: "node",
  roots: ["<rootDir>/src"],
  testMatch: ["**/*.spec.ts"],
  transform: { "^.+\\.ts$": ["ts-jest", { tsconfig: { module: "commonjs", esModuleInterop: true, isolatedModules: true } }] },
  passWithNoTests: true,
};
