import AppKit
import Darwin

let arguments = Array(CommandLine.arguments.dropFirst())
guard arguments.count == 2,
      ["--validate-only", "--approve", "--approve-hello"].contains(arguments[0]),
      arguments[1].utf8.count == 64,
      arguments[1].utf8.allSatisfy({ (48...57).contains($0) || (97...102).contains($0) })
else { exit(2) }

if arguments[0] == "--validate-only" {
    print("DOSAI_GEMMA_DIALOG_VALIDATED")
    exit(0)
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let alert = NSAlert()
let hello = arguments[0] == "--approve-hello"
alert.messageText = hello ? "Approve one Hello! review on this M1?" : "Approve one local Gemma review?"
let scope = hello
    ? "Run Gemma 4 once on the fixed Hello! button-label exercise. No repository, network, tools or model writes. Maximum external cost $0. Limit 128 generated tokens and 60 seconds. Return up to two examples to the paired dashboard."
    : "The M1 will run Gemma 4 once against the synthetic first-or-zero coverage sample. The model process cannot use the network or write files. The maximum external cost is $0. The request is capped at 64 generated tokens and 60 seconds. It returns a synthetic coverage result."
alert.informativeText = """
\(scope)

Approval SHA-256
\(arguments[1])

Choose Deny to cancel. To stop after approval, press Control-C in Terminal.
"""
alert.addButton(withTitle: "Deny").keyEquivalent = "\r"
alert.addButton(withTitle: "Approve one review").keyEquivalent = ""
if #available(macOS 14.0, *) {
    app.activate()
} else {
    app.activate(ignoringOtherApps: true)
}
guard alert.runModal() == .alertSecondButtonReturn else { exit(3) }
print(arguments[1])
