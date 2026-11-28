; oIDE additions to electron-builder's Windows (NSIS) installer, included as build/installer.nsh.
; Docs: docs/wiki/pages/file-associations.md.
;
; - Always: oIDE is listed under "Open with" for JavaScript, TypeScript, HTML, CSS and Markdown
;   files, and under Settings > Apps > Default apps (Capabilities + RegisteredApplications).
; - Only when the user ticks the box on the "Default editor" page (or passes --default-editor to a
;   silent install): oIDE becomes the default app for those extensions. The previous default is kept
;   and put back when the box is unticked later or oIDE is uninstalled.
; - Updates (silent, by electron-updater) keep the last choice (HKCU\Software\oIDE DefaultEditor).
; - Windows keeps a user's own pick (UserChoice) above any installer: after an interactive install
;   when the box was just ticked, Settings > Default apps opens on oIDE so the user can confirm it.
;
; Keep the extension list (oideForEachType) in sync with src/main/file-associations.ts:
; src/main/file-associations.test.ts checks it.

!include nsDialogs.nsh
!include LogicLib.nsh

!define OIDE_KEY "Software\oIDE"
!define OIDE_CAPABILITIES "Software\oIDE\Capabilities"
!define OIDE_OPEN_COMMAND `"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"`

; Every associated extension, as `MACRO <extension> <type id>`. ProgIDs are oIDE.<type id>.
!macro oideForEachType MACRO
  !insertmacro ${MACRO} "js" "javascript"
  !insertmacro ${MACRO} "mjs" "javascript"
  !insertmacro ${MACRO} "cjs" "javascript"
  !insertmacro ${MACRO} "jsx" "javascript"
  !insertmacro ${MACRO} "ts" "typescript"
  !insertmacro ${MACRO} "mts" "typescript"
  !insertmacro ${MACRO} "cts" "typescript"
  !insertmacro ${MACRO} "tsx" "typescript"
  !insertmacro ${MACRO} "html" "html"
  !insertmacro ${MACRO} "htm" "html"
  !insertmacro ${MACRO} "css" "css"
  !insertmacro ${MACRO} "md" "markdown"
  !insertmacro ${MACRO} "markdown" "markdown"
!macroend

; One ProgID per type: the name Explorer shows, oIDE's icon, and how to open it.
!macro oideProgId ID NAME
  WriteRegStr SHELL_CONTEXT "Software\Classes\oIDE.${ID}" "" "${NAME} file"
  WriteRegStr SHELL_CONTEXT "Software\Classes\oIDE.${ID}\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr SHELL_CONTEXT "Software\Classes\oIDE.${ID}\shell" "" "open"
  WriteRegStr SHELL_CONTEXT "Software\Classes\oIDE.${ID}\shell\open" "" "Open with oIDE"
  WriteRegStr SHELL_CONTEXT "Software\Classes\oIDE.${ID}\shell\open\command" "" `${OIDE_OPEN_COMMAND}`
!macroend

!macro oideForEachProgId MACRO
  !insertmacro ${MACRO} "javascript" "JavaScript"
  !insertmacro ${MACRO} "typescript" "TypeScript"
  !insertmacro ${MACRO} "html" "HTML"
  !insertmacro ${MACRO} "css" "CSS"
  !insertmacro ${MACRO} "markdown" "Markdown"
!macroend

!macro oideRemoveProgId ID NAME
  DeleteRegKey SHELL_CONTEXT "Software\Classes\oIDE.${ID}"
!macroend

; Put back the default app oIDE replaced, when the extension still opens with oIDE. Uses $R9.
!macro oideUnsetDefault EXT ID
  ReadRegStr $R9 SHELL_CONTEXT "Software\Classes\.${EXT}" ""
  ${If} $R9 == "oIDE.${ID}"
    ReadRegStr $R9 SHELL_CONTEXT "Software\Classes\.${EXT}" "oIDE.Previous"
    ${If} $R9 == ""
      DeleteRegValue SHELL_CONTEXT "Software\Classes\.${EXT}" ""
    ${Else}
      WriteRegStr SHELL_CONTEXT "Software\Classes\.${EXT}" "" "$R9"
    ${EndIf}
  ${EndIf}
  DeleteRegValue SHELL_CONTEXT "Software\Classes\.${EXT}" "oIDE.Previous"
!macroend

!macro oideRemoveType EXT ID
  !insertmacro oideUnsetDefault "${EXT}" "${ID}"
  DeleteRegValue SHELL_CONTEXT "Software\Classes\.${EXT}\OpenWithProgids" "oIDE.${ID}"
  DeleteRegKey /ifempty SHELL_CONTEXT "Software\Classes\.${EXT}\OpenWithProgids"
  DeleteRegKey /ifempty SHELL_CONTEXT "Software\Classes\.${EXT}"
!macroend

; Tell Explorer the associations changed.
!macro oideNotifyShell
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend

!ifndef BUILD_UNINSTALLER
  ; "1" when oIDE should be the default editor for the associated types.
  Var oideDefaultEditor
  Var oideDefaultEditorBox
  ; The choice before this install ("1" when oIDE already was the default editor).
  Var oideWasDefaultEditor

  ; "Open with" for one extension, and the default app when the user chose it. Uses $R9.
  !macro oideRegisterType EXT ID
    WriteRegNone SHELL_CONTEXT "Software\Classes\.${EXT}\OpenWithProgids" "oIDE.${ID}"
    WriteRegStr SHELL_CONTEXT "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}\SupportedTypes" ".${EXT}" ""
    WriteRegStr SHELL_CONTEXT "${OIDE_CAPABILITIES}\FileAssociations" ".${EXT}" "oIDE.${ID}"
    ${If} $oideDefaultEditor == "1"
      ReadRegStr $R9 SHELL_CONTEXT "Software\Classes\.${EXT}" ""
      ${If} $R9 != "oIDE.${ID}"
        WriteRegStr SHELL_CONTEXT "Software\Classes\.${EXT}" "oIDE.Previous" "$R9"
        WriteRegStr SHELL_CONTEXT "Software\Classes\.${EXT}" "" "oIDE.${ID}"
      ${EndIf}
    ${Else}
      !insertmacro oideUnsetDefault "${EXT}" "${ID}"
    ${EndIf}
  !macroend

  ; .onInit: the last choice (updates and reinstalls keep it); --default-editor turns it on for a silent install.
  !macro customInit
    Push $R0
    Push $R1
    StrCpy $oideDefaultEditor "0"
    StrCpy $oideWasDefaultEditor "0"
    ReadRegStr $R0 HKCU "${OIDE_KEY}" "DefaultEditor"
    ${If} $R0 == "1"
      StrCpy $oideDefaultEditor "1"
      StrCpy $oideWasDefaultEditor "1"
    ${EndIf}
    ${GetParameters} $R0
    ClearErrors
    ${GetOptions} $R0 "--default-editor" $R1
    ; The bare switch: GetOptions matches a prefix ("--default-editor=0" is not it), and its value
    ; runs to the next "-", so a following "/S" or "/D=…" shows up as the value.
    ${IfNot} ${Errors}
      StrCpy $R0 $R1 1
      ${If} $R1 == ""
      ${OrIf} $R0 == "/"
        StrCpy $oideDefaultEditor "1"
      ${EndIf}
    ${EndIf}
    Pop $R1
    Pop $R0
  !macroend

  ; The "Default editor" page, after the folder page (skipped on updates).
  !macro customPageAfterChangeDir
    Page custom oideDefaultEditorPage oideDefaultEditorPageLeave

    Function oideDefaultEditorPage
      ${If} ${isUpdated}
        Abort
      ${EndIf}
      !insertmacro MUI_HEADER_TEXT "Default editor" "Choose which files open in oIDE when you double-click them."
      nsDialogs::Create 1018
      Pop $0
      ${If} $0 == error
        Abort
      ${EndIf}
      ${NSD_CreateLabel} 0 0 100% 30u "oIDE is always listed under Open with for JavaScript, TypeScript, HTML, CSS and Markdown files. It can also open them when you double-click them: a file inside one of your projects opens in that project, any other file opens on its own."
      Pop $0
      ${NSD_CreateCheckbox} 0 38u 100% 12u "&Make oIDE the default editor for .js, .ts, .html, .css and .md files"
      Pop $oideDefaultEditorBox
      ${If} $oideDefaultEditor == "1"
        ${NSD_Check} $oideDefaultEditorBox
      ${EndIf}
      ${NSD_CreateLabel} 0 56u 100% 30u "Also .mjs, .cjs, .jsx, .mts, .cts, .tsx, .htm and .markdown. If you picked another app for one of these, Windows keeps it: Default apps opens on oIDE after the install so you can confirm. Run the installer again to change this; uninstalling oIDE puts the previous defaults back."
      Pop $0
      nsDialogs::Show
    FunctionEnd

    Function oideDefaultEditorPageLeave
      ${NSD_GetState} $oideDefaultEditorBox $0
      ${If} $0 == ${BST_CHECKED}
        StrCpy $oideDefaultEditor "1"
      ${Else}
        StrCpy $oideDefaultEditor "0"
      ${EndIf}
    FunctionEnd
  !macroend

  !macro customInstall
    Push $R9
    ; Moving from "Only for me" to "Anyone": the per-user install's uninstall step ran as an update and
    ; left its keys, which would win over these (HKCU over HKLM) and point at the removed oide.exe.
    ${If} $installMode == "all"
      SetShellVarContext current
      !insertmacro oideForEachType oideRemoveType
      !insertmacro oideForEachProgId oideRemoveProgId
      DeleteRegKey SHELL_CONTEXT "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}"
      DeleteRegValue SHELL_CONTEXT "Software\RegisteredApplications" "oIDE"
      DeleteRegKey SHELL_CONTEXT "${OIDE_CAPABILITIES}"
      SetShellVarContext all
    ${EndIf}
    !insertmacro oideForEachProgId oideProgId
    !insertmacro oideForEachType oideRegisterType
    ; Open with › oIDE for these types, and Settings › Apps › Default apps › oIDE.
    WriteRegStr SHELL_CONTEXT "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}" "FriendlyAppName" "oIDE"
    WriteRegStr SHELL_CONTEXT "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}\shell\open\command" "" `${OIDE_OPEN_COMMAND}`
    WriteRegStr SHELL_CONTEXT "${OIDE_CAPABILITIES}" "ApplicationName" "oIDE"
    WriteRegStr SHELL_CONTEXT "${OIDE_CAPABILITIES}" "ApplicationDescription" "Run many coding agents in parallel, and edit their files."
    WriteRegStr SHELL_CONTEXT "Software\RegisteredApplications" "oIDE" "${OIDE_CAPABILITIES}"
    WriteRegStr HKCU "${OIDE_KEY}" "DefaultEditor" "$oideDefaultEditor"
    !insertmacro oideNotifyShell
    ; Windows keeps the user's own pick per extension (UserChoice) above any installer's default: when
    ; the box was ticked in an interactive install, open Default apps on oIDE so they can confirm it.
    ${If} $oideDefaultEditor == "1"
    ${AndIf} $oideWasDefaultEditor != "1"
    ${AndIfNot} ${Silent}
    ${AndIfNot} ${isUpdated}
      ${If} $installMode == "all"
        ${StdUtils.ExecShellAsUser} $R9 "ms-settings:defaultapps?registeredAppMachine=oIDE" "open" ""
      ${Else}
        ${StdUtils.ExecShellAsUser} $R9 "ms-settings:defaultapps?registeredAppUser=oIDE" "open" ""
      ${EndIf}
    ${EndIf}
    Pop $R9
  !macroend
!endif

; Uninstall (not the uninstall step of an update): every trace, and the previous defaults back.
!macro customUnInstall
  ${IfNot} ${isUpdated}
    Push $R9
    !insertmacro oideForEachType oideRemoveType
    !insertmacro oideForEachProgId oideRemoveProgId
    DeleteRegKey SHELL_CONTEXT "Software\Classes\Applications\${APP_EXECUTABLE_FILENAME}"
    DeleteRegValue SHELL_CONTEXT "Software\RegisteredApplications" "oIDE"
    DeleteRegKey SHELL_CONTEXT "${OIDE_CAPABILITIES}"
    DeleteRegValue HKCU "${OIDE_KEY}" "DefaultEditor"
    DeleteRegKey /ifempty SHELL_CONTEXT "${OIDE_KEY}"
    DeleteRegKey /ifempty HKCU "${OIDE_KEY}"
    !insertmacro oideNotifyShell
    Pop $R9
  ${EndIf}
!macroend
