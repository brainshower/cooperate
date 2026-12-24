-- Makes corpus/spreadsheet/numbers-list.xlsx: invented list, a formula column, exported as Excel.
-- Replace OUT with an output path in a scratch folder, then: osascript make-numbers-fixture.applescript
-- (Numbers needs the folder to exist; a prompt or a run over 60 seconds means skip it.)
tell application "Numbers"
  set d to make new document
  tell d
    tell sheet 1
      set name to "List"
      tell table 1
        set value of cell 1 of row 1 to "ID"
        set value of cell 2 of row 1 to "Name"
        set value of cell 3 of row 1 to "Qty"
        set value of cell 4 of row 1 to "Double"
        repeat with i from 2 to 5
          set value of cell 1 of row i to ("n" & (i - 1))
          set value of cell 2 of row i to ("Specimen " & (i - 1))
          set value of cell 3 of row i to (i * 3)
          set value of cell 4 of row i to ("=C" & i & "*2")
        end repeat
      end tell
    end tell
  end tell
  export d to POSIX file "OUT" as Microsoft Excel
  close d saving no
end tell
