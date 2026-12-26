// macOS production smoke only. Preserve every native flavor in memory,
// even when the Electron child fails after navigator.clipboard.writeText.
import AppKit

let board = NSPasteboard.general
let marker = CommandLine.arguments[1]
func snapshot() -> [[String: Data]] {
    (board.pasteboardItems ?? []).map { item in
        var row = [String: Data]()
        for type in item.types {
            guard let bytes = item.data(forType: type) else { exit(2) }
            row[type.rawValue] = bytes
        }
        return row
    }
}
let initial = board.changeCount
let saved = snapshot()
let items = saved.map { values in
    let item = NSPasteboardItem()
    for (type, data) in values {
        guard item.setData(data, forType: .init(type)) else { exit(3) }
    }
    return item
}
guard board.changeCount == initial else { exit(4) }
FileHandle.standardOutput.write(Data("ready\n".utf8))
_ = readLine()
let current = board.changeCount
guard board.string(forType: .string) == marker, current == board.changeCount else { exit(5) }
board.clearContents()
if !items.isEmpty && !board.writeObjects(items) { exit(6) }
guard snapshot() == saved else { exit(7) }
