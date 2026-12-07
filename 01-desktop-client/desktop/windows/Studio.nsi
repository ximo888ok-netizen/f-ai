Unicode true
Name "F-AI Studio"
OutFile "${OUTPUT_FILE}"
InstallDir "$LOCALAPPDATA\Programs\F-AI Studio"
RequestExecutionLevel user
SetCompressor /SOLID lzma
ShowInstDetails show

!include "MUI2.nsh"
!include "x64.nsh"
!include "FileFunc.nsh"
Var updateMode
Var resumeCloud
Var installerGuard
Var cloudGuard
Var deviceGuard
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "F-AI Studio"
VIAddVersionKey "FileDescription" "F-AI Studio 本机体验安装程序"
VIAddVersionKey "FileVersion" "${VERSION}测试"
VIAddVersionKey "LegalCopyright" "See bundled license notices"
!define APP_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\F-AI-Studio"
!define MUI_ABORTWARNING
!define MUI_ICON "${APP_ICON}"
!define MUI_UNICON "${APP_ICON}"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\F-AI Studio.exe"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

!macro ReleaseWorkspaces
  ${If} $cloudGuard != 0
    System::Call 'kernel32::CloseHandle(p $cloudGuard)'
    StrCpy $cloudGuard 0
  ${EndIf}
  ${If} $deviceGuard != 0
    System::Call 'kernel32::CloseHandle(p $deviceGuard)'
    StrCpy $deviceGuard 0
  ${EndIf}
!macroend

!macro RequireClosed
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\FAI.Studio.Installer") p .r0 ?e'
  Pop $1
  StrCpy $installerGuard $0
  ${If} $0 = 0
  ${OrIf} $1 = 183
    SetErrorLevel 16
    Abort
  ${EndIf}
  StrCpy $2 0
  checkWindows:
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\FAI.Studio.Desktop") p .r0 ?e'
  Pop $1
  StrCpy $cloudGuard $0
  ${If} $0 = 0
  ${OrIf} $1 = 183
    Goto workspaceBusy
  ${EndIf}
  System::Call 'kernel32::CreateMutexW(p 0, i 0, w "Local\FAI.Studio.DeviceTrial") p .r0 ?e'
  Pop $1
  StrCpy $deviceGuard $0
  ${If} $0 != 0
  ${AndIf} $1 != 183
    Goto workspaceClosed
  ${EndIf}
  workspaceBusy:
  !insertmacro ReleaseWorkspaces
  ${If} $updateMode = 1
  ${AndIf} $2 < 60
    Sleep 1000
    IntOp $2 $2 + 1
    Goto checkWindows
  ${EndIf}
  MessageBox MB_OK|MB_ICONEXCLAMATION "请先关闭 F-AI Studio，再继续操作。" /SD IDOK
  SetErrorLevel 16
  Abort
  workspaceClosed:
!macroend

Function .onInit
  SetShellVarContext current
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/FAIUPDATE" $1
  ${IfNot} ${Errors}
  ${AndIf} $1 == ""
    StrCpy $updateMode 1
    ClearErrors
    ${GetOptions} $0 "/FAICLOUD" $1
    ${IfNot} ${Errors}
    ${AndIf} $1 == ""
      StrCpy $resumeCloud 1
    ${EndIf}
  ${EndIf}
  ${IfNot} ${IsNativeAMD64}
    MessageBox MB_OK|MB_ICONEXCLAMATION "此安装包需要 x64 版 Windows。" /SD IDOK
    SetErrorLevel 17
    Abort
  ${EndIf}
  !insertmacro RequireClosed
FunctionEnd

Function un.onInit
  SetShellVarContext current
  !insertmacro RequireClosed
FunctionEnd

Section "F-AI Studio"
  ${If} $updateMode = 1
    InitPluginsDir
    SetOutPath "$PLUGINSDIR"
    File /oname=ApplyUpdate.exe "${UPDATE_HELPER}"
    nsExec::ExecToStack '"$PLUGINSDIR\ApplyUpdate.exe" prepare "$INSTDIR" ${PAYLOAD_BYTES}'
    Pop $0
    Pop $1
    ${If} $0 != 0
      DetailPrint "$1"
      SetErrorLevel 18
      Abort
    ${EndIf}
    SetOutPath "$INSTDIR.fai-update\payload"
  ${Else}
    SetOutPath "$INSTDIR"
  ${EndIf}
  File /r "${PAYLOAD_DIR}\*"
  WriteUninstaller "$OUTDIR\Uninstall.exe"
  ${If} $updateMode = 1
    SetOutPath "$INSTDIR"
    nsExec::ExecToStack '"$PLUGINSDIR\ApplyUpdate.exe" commit "$INSTDIR"'
    Pop $0
    Pop $1
    ${If} $0 != 0
      DetailPrint "$1"
      SetErrorLevel 19
      Abort
    ${EndIf}
  ${EndIf}
  CreateShortcut "$SMPROGRAMS\F-AI Studio.lnk" "$INSTDIR\F-AI Studio.exe"
  CreateShortcut "$DESKTOP\F-AI Studio.lnk" "$INSTDIR\F-AI Studio.exe"
  WriteRegStr HKCU "${APP_KEY}" "DisplayName" "F-AI Studio"
  WriteRegStr HKCU "${APP_KEY}" "DisplayVersion" "${VERSION}测试"
  WriteRegStr HKCU "${APP_KEY}" "DisplayIcon" "$INSTDIR\F-AI Studio.exe"
  WriteRegStr HKCU "${APP_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${APP_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${APP_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${APP_KEY}" "NoRepair" 1
  ${If} $updateMode = 1
    !insertmacro ReleaseWorkspaces
    ClearErrors
    ${If} $resumeCloud = 1
      Exec '"$INSTDIR\F-AI Studio.exe" --cloud'
    ${Else}
      Exec '"$INSTDIR\F-AI Studio.exe"'
    ${EndIf}
    ${If} ${Errors}
      SetErrorLevel 20
      Abort
    ${EndIf}
  ${Else}
    !insertmacro ReleaseWorkspaces
  ${EndIf}
SectionEnd

Section "Uninstall"
  Delete "$SMPROGRAMS\F-AI Studio.lnk"
  Delete "$DESKTOP\F-AI Studio.lnk"
  DeleteRegKey HKCU "${APP_KEY}"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "F-AI Studio"
  !include /CHARSET=UTF8 "${UNINSTALL_FILES}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
