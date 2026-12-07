## [2026-12-07] build | Files and terminal tabs ask in in-app dialogs, not window.confirm

The last two `window.confirm` boxes in the renderer are gone. Closing Files tabs with unsaved changes
opens `UnsavedChangesDialog` (Save / Don't save / Cancel; Save writes through the editor's saver, a
failed write keeps the tabs open and names why), and closing a running script or install terminal tab
asks "Stop {title}?" (Stop and close / Cancel) in a `Dialog`. Both trap focus, take Esc as Cancel and
return focus. Pages: [screen-files](../pages/screen-files.md).
