; ============================================================================
; DevAtlas custom NSIS hooks
;
; Adds an optional "Install AI CLIs" page right after the install directory
; page, then launches bin/install-clis.ps1 (unpacked to
; resources/app.asar.unpacked/bin) in a visible PowerShell window.
;
; The CLI page is skipped automatically by NSIS in silent installs (/S); the
; customInstall macro also guards on IfSilent so nothing runs unattended.
; ============================================================================

!ifndef BUILD_UNINSTALLER

!ifndef NSDIALOGS_INCLUDED
  !include "nsDialogs.nsh"
!endif

!ifndef LOGICLIB
  !include "LogicLib.nsh"
!endif

; MUI2 provides MUI_HEADER_TEXT; guarded include so the template's own
; !include "MUI2.nsh" stays harmless.
!ifndef MUI_INCLUDED
  !include "MUI2.nsh"
!endif

Var CliDialog
Var CliDescLabel
Var CbClaude
Var CbAgy
Var CbCodex
Var InstallClaude
Var InstallAgy
Var InstallCodex
Var NoteLabel

; Insert the optional companion-CLI page after the install directory page.
!macro customPageAfterChangeDir
  Page custom CliCompanionPageCreate CliCompanionPageLeave
!macroend

Function CliCompanionPageCreate
  IfSilent cliCompanionSilent

  !insertmacro MUI_HEADER_TEXT "Install AI CLIs (Optional)" "Install Claude Code (cc), Antigravity (agy) and Codex alongside DevAtlas."

  nsDialogs::Create 1018
  Pop $CliDialog
  ${If} $CliDialog == error
    Abort
  ${EndIf}

  ; ---- Detect already-installed CLIs -------------------------------------
  ReadEnvStr $R1 "USERPROFILE"

  ; $R2 = Claude Code installed
  StrCpy $R2 0
  IfFileExists "$APPDATA\npm\claude.cmd" cliClaudePresent
  IfFileExists "$R1\.local\bin\claude.exe" cliClaudePresent
  Goto cliClaudeChecked
  cliClaudePresent:
    StrCpy $R2 1
  cliClaudeChecked:

  ; $R3 = Antigravity (agy) installed
  StrCpy $R3 0
  IfFileExists "$LOCALAPPDATA\agy\bin\agy.exe" cliAgyPresent
  IfFileExists "$R1\.local\bin\agy.exe" cliAgyPresent
  Goto cliAgyChecked
  cliAgyPresent:
    StrCpy $R3 1
  cliAgyChecked:

  ; $R4 = Codex installed
  StrCpy $R4 0
  IfFileExists "$APPDATA\npm\codex.cmd" cliCodexPresent
  Goto cliCodexChecked
  cliCodexPresent:
    StrCpy $R4 1
  cliCodexChecked:

  ; ---- Layout -------------------------------------------------------------
  ${NSD_CreateLabel} 0 0 100% 30u "DevAtlas orchestrates Claude Code (cc), Antigravity (agy), and OpenAI Codex (codex). Check the CLIs you want to install together now (or uncheck to install later inside DevAtlas):"
  Pop $CliDescLabel

  ${NSD_CreateCheckbox} 0 34u 100% 12u "Claude Code (cc)  -  npm i -g @anthropic-ai/claude-code"
  Pop $CbClaude
  ${If} $R2 == 1
    ${NSD_SetText} $CbClaude "Claude Code (cc)  -  npm i -g @anthropic-ai/claude-code [Installed]"
  ${Else}
    ${NSD_Check} $CbClaude
  ${EndIf}

  ${NSD_CreateCheckbox} 0 50u 100% 12u "Antigravity CLI (agy)  -  irm https://antigravity.google/cli/install.ps1 | iex"
  Pop $CbAgy
  ${If} $R3 == 1
    ${NSD_SetText} $CbAgy "Antigravity CLI (agy)  -  irm https://antigravity.google/cli/install.ps1 | iex [Installed]"
  ${Else}
    ${NSD_Check} $CbAgy
  ${EndIf}

  ${NSD_CreateCheckbox} 0 66u 100% 12u "OpenAI Codex CLI (codex)  -  npm i -g @openai/codex"
  Pop $CbCodex
  ${If} $R4 == 1
    ${NSD_SetText} $CbCodex "OpenAI Codex CLI (codex)  -  npm i -g @openai/codex [Installed]"
  ${Else}
    ${NSD_Check} $CbCodex
  ${EndIf}

  ${NSD_CreateLabel} 0 86u 100% 26u "Tip: Claude Code and Codex require Node.js / npm. Selected tools will install in a PowerShell window at the end of setup."
  Pop $NoteLabel

  nsDialogs::Show
  Goto cliCompanionCreateDone

  cliCompanionSilent:
    StrCpy $InstallClaude ""
    StrCpy $InstallAgy ""
    StrCpy $InstallCodex ""
    Abort

  cliCompanionCreateDone:
FunctionEnd

Function CliCompanionPageLeave
  ${NSD_GetState} $CbClaude $InstallClaude
  ${NSD_GetState} $CbAgy $InstallAgy
  ${NSD_GetState} $CbCodex $InstallCodex
FunctionEnd

!macro customInstall
  IfSilent skipCliInstall

  StrCpy $R0 ""
  ${If} $InstallClaude == ${BST_CHECKED}
    StrCpy $R0 "claude"
  ${EndIf}
  ${If} $InstallAgy == ${BST_CHECKED}
    ${If} $R0 == ""
      StrCpy $R0 "agy"
    ${Else}
      StrCpy $R0 "$R0,agy"
    ${EndIf}
  ${EndIf}
  ${If} $InstallCodex == ${BST_CHECKED}
    ${If} $R0 == ""
      StrCpy $R0 "codex"
    ${Else}
      StrCpy $R0 "$R0,codex"
    ${EndIf}
  ${EndIf}

  ${If} $R0 != ""
    Exec 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\resources\app.asar.unpacked\bin\install-clis.ps1" -Clis "$R0"'
  ${EndIf}

  skipCliInstall:
!macroend

!endif
