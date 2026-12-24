import { expect, test } from "vitest";
import { shimTarget } from "./local-cli-shim";

test.each([
  [
    'IF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
    "node_modules\\@openai\\codex\\bin\\codex.js",
  ],
  [
    '"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*',
    "node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe",
  ],
  [
    'node  "%~dp0\\global\\5\\node_modules\\@openai\\codex\\bin\\codex.js" %*',
    "global\\5\\node_modules\\@openai\\codex\\bin\\codex.js",
  ],
  ["@echo off\r\ncalc.exe", undefined],
])("finds the program behind a Windows shim", (shim, target) => {
  expect(shimTarget(shim)).toBe(target);
});
