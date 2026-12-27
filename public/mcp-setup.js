/* Twiggy Genie — MCP setup snippet builders and method picker.
 * Classic script that exposes window.TwiggyMcpSetup; loaded before app.js.
 * Pure string/DOM-label helpers: no app state, no network calls. */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

  function isWindowsClient() {
    const ua = navigator.userAgent || "";
    return /Windows/i.test(ua) || /Win/i.test(navigator.platform || "");
  }

  const LIVE_ORIGIN = "https://twiggy-genie-vmls.onrender.com";

  function mcpPageIsLocal() {
    return /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(window.location.origin);
  }

  // Claude's custom connectors connect from Anthropic's servers, so they need the deployed HTTPS URL.
  function mcpClaudeConnectorUrl() {
    const origin = window.location.origin;
    const reachable = window.location.protocol === "https:" && !mcpPageIsLocal();
    return (reachable ? origin : LIVE_ORIGIN) + "/mcp";
  }

  function cursorInstallUrl(token) {
    const cfg = JSON.stringify({
      url: window.location.origin + "/mcp",
      headers: { Authorization: "Bearer " + (token || "<YOUR_KEY>") },
    });
    return "cursor://anysphere.cursor-deeplink/mcp/install?name=twiggy-genie&config=" + encodeURIComponent(btoa(cfg));
  }

  function mcpSnippets(token) {
    const origin = window.location.origin;
    const mcpUrl = origin + "/mcp";
    const t = token || "<YOUR_KEY>";
    const headerValue = "Authorization: Bearer " + t;
    const cursorConfig = {
      mcpServers: {
        "twiggy-genie": {
          url: mcpUrl,
          headers: { Authorization: "Bearer " + t },
        },
      },
    };
    const curlText = [
      "# 1) Create a fresh test user and bearer token",
      `curl -s -X POST ${origin}/api/eval/token \\`,
      '  -H "Content-Type: application/json" \\',
      `  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'`,
      "",
      "# 2) List the eight MCP tools over Streamable HTTP",
      `curl -s ${mcpUrl} \\`,
      `  -H "${headerValue}" \\`,
      '  -H "Content-Type: application/json" \\',
      '  -H "Accept: application/json, text/event-stream" \\',
      `  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'`,
    ].join("\n");
    return {
      cursorText: JSON.stringify(cursorConfig, null, 2),
      headerLine: headerValue,
      curlText,
    };
  }

  function powershellSetupCommand(kind, token) {
    const origin = window.location.origin;
    const t = token || "<YOUR_KEY>";
    const isClaude = kind === "claude";
    const entry = isClaude
      ? {
          command: "cmd",
          args: ["/c", "npx", "-y", "mcp-remote", origin + "/mcp", "--header", "Authorization: Bearer " + t],
        }
      : { url: origin + "/mcp", headers: { Authorization: "Bearer " + t } };
    const entryJson = JSON.stringify(entry);
    const pathLine = isClaude
      ? "$p = Join-Path $env:APPDATA 'Claude\\claude_desktop_config.json'"
      : "$p = Join-Path $env:USERPROFILE '.cursor\\mcp.json'";
    const doneLine = isClaude
      ? "Done. Twiggy Genie is added to Claude Desktop. Close Claude completely, then open it again."
      : "Done. Twiggy Genie is added to Cursor. Open Cursor > Settings > MCP and switch twiggy-genie on.";
    return [
      pathLine,
      "New-Item -ItemType Directory -Force (Split-Path $p) | Out-Null",
      "$cfg = $null",
      "if (Test-Path $p) {",
      "  $raw = Get-Content -Raw $p",
      "  if (-not [string]::IsNullOrWhiteSpace($raw)) {",
      "    try { $cfg = $raw | ConvertFrom-Json } catch { Write-Host 'The existing file is not valid JSON. Nothing was changed.'; exit 1 }",
      "  }",
      '  Copy-Item $p "$p.bak" -Force',
      "}",
      "if ($null -eq $cfg) { $cfg = New-Object psobject }",
      "if (-not ($cfg.PSObject.Properties.Name -contains 'mcpServers') -or $null -eq $cfg.mcpServers) {",
      "  if ($cfg.PSObject.Properties.Name -contains 'mcpServers') { $cfg.mcpServers = New-Object psobject } else { $cfg | Add-Member -NotePropertyName mcpServers -NotePropertyValue (New-Object psobject) }",
      "}",
      `$entry = '${entryJson}' | ConvertFrom-Json`,
      "if ($cfg.mcpServers.PSObject.Properties.Name -contains 'twiggy-genie') { $cfg.mcpServers.'twiggy-genie' = $entry } else { $cfg.mcpServers | Add-Member -NotePropertyName 'twiggy-genie' -NotePropertyValue $entry }",
      "[System.IO.File]::WriteAllText($p, ($cfg | ConvertTo-Json -Depth 10), (New-Object System.Text.UTF8Encoding($false)))",
      `Write-Host '${doneLine}'`,
    ].join("\n");
  }

  function showMcpMethod(panelId, name, open = true) {
    const panel = $(panelId);
    if (!panel) return;
    for (const btn of panel.querySelectorAll("[data-mcp-method]")) {
      const active = open && btn.dataset.mcpMethod === name;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
      btn.setAttribute("aria-expanded", active ? "true" : "false");
    }
    for (const wrap of panel.querySelectorAll(".mcp-method")) {
      const tab = wrap.querySelector("[data-mcp-method]");
      wrap.classList.toggle("is-open", open && !!tab && tab.dataset.mcpMethod === name);
    }
    for (const el of panel.querySelectorAll("[data-mcp-method-panel]")) {
      el.hidden = !(open && el.dataset.mcpMethodPanel === name);
    }
  }

  window.TwiggyMcpSetup = Object.freeze({
    LIVE_ORIGIN,
    isWindowsClient,
    mcpPageIsLocal,
    mcpClaudeConnectorUrl,
    cursorInstallUrl,
    mcpSnippets,
    powershellSetupCommand,
    showMcpMethod,
  });
})();
