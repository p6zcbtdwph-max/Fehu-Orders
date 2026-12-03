// Schutz vor einem falschen Claude-Eintrag (03.12.2026): Steht in Claude Desktop die App selbst als
// Programm für den Vermittler (…/MacOS/Fehu Orders …/orders-mcp.cjs, ELECTRON_RUN_AS_NODE=1), ginge
// wegen der abgeschalteten runAsNode-Sperre die ganze App auf, und zwar bei jedem Neuversuch von
// Claude Desktop. Dann beendet sich die App sofort wieder, bevor ein Fenster oder Dock-Symbol kommt,
// und schreibt ins Claude-Protokoll, was zu tun ist. Dieses Modul muss als erstes geladen werden.

/** Wurde die App mit einer *-mcp.cjs als Argument gestartet (also von Claude Desktop als MCP-Server)? */
export function istFalscherMcpStart(argv: string[] = process.argv): boolean {
  return argv.slice(1).some((a) => /-mcp\.cjs$/.test(a))
}

if (istFalscherMcpStart()) {
  process.stderr.write(
    '[fehu-orders] Falscher Eintrag in Claude Desktop: Fehu Orders wurde als Programm für den Vermittler gestartet. ' +
      'Die App öffnet sich deshalb nicht. Bitte im Fehu-Finance-Launcher „Mit Claude verbinden“ ausführen ' +
      '(ab dem Launcher-Update trägt er den Node vom Mac ein) oder scripts/claude-verbinden.command doppelklicken.\n',
  )
  process.exit(1)
}
