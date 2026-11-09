Unicode True
!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"

Name "RABBIT//HOLE"
OutFile "${SETUP_EXE}"
InstallDir "$LOCALAPPDATA\Programs\RabbitHole"
InstallDirRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\RabbitHole" "InstallLocation"
RequestExecutionLevel user
SetCompressor /SOLID lzma
VIProductVersion "0.1.0.0"
VIAddVersionKey "ProductName" "RABBIT//HOLE"
VIAddVersionKey "FileDescription" "RABBIT//HOLE Windows Setup"
VIAddVersionKey "FileVersion" "0.1.0"
VIAddVersionKey "LegalCopyright" "RABBIT//HOLE contributors"
!define MUI_ICON "${PAYLOAD}\RabbitHole.ico"
!define MUI_UNICON "${PAYLOAD}\RabbitHole.ico"
!define MUI_FINISHPAGE_RUN "$INSTDIR\RabbitHole.exe"
!define MUI_FINISHPAGE_RUN_NOTCHECKED
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Var ExtractOnly

Function .onInit
    ${IfNot} ${RunningX64}
        MessageBox MB_ICONSTOP "RABBIT//HOLE requires 64-bit Windows."
        Abort
    ${EndIf}
    ${GetParameters} $0
    ClearErrors
    ${GetOptions} $0 "/EXTRACTONLY" $1
    ${IfNot} ${Errors}
        StrCpy $ExtractOnly "1"
    ${EndIf}
FunctionEnd

Section "Install workbench"
    SetShellVarContext current
    ${If} $ExtractOnly != "1"
        Call CheckWorkbenchStopped
    ${EndIf}
    ${If} ${FileExists} "$INSTDIR\*.*"
    ${AndIfNot} ${FileExists} "$INSTDIR\RabbitHole.exe"
        MessageBox MB_ICONSTOP "Choose an empty folder for RABBIT//HOLE." /SD IDOK
        SetErrorLevel 1
        Abort
    ${EndIf}

    SetOutPath "$INSTDIR"
    File /r "${PAYLOAD}\*.*"
    ${If} $ExtractOnly != "1"
        WriteUninstaller "$INSTDIR\Uninstall.exe"
        CreateDirectory "$SMPROGRAMS\RABBIT-HOLE"
        CreateShortcut "$SMPROGRAMS\RABBIT-HOLE\RABBIT-HOLE.lnk" "$INSTDIR\RabbitHole.exe"
        CreateShortcut "$SMPROGRAMS\RABBIT-HOLE\RABBIT-HOLE (LAN).lnk" "$INSTDIR\RabbitHole.exe" "--lan 192.168.0.0/24"
        WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\RabbitHole" "DisplayName" "RABBIT//HOLE"
        WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\RabbitHole" "DisplayVersion" "0.1.0"
        WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\RabbitHole" "InstallLocation" "$INSTDIR"
        WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\RabbitHole" "DisplayIcon" "$INSTDIR\RabbitHole.exe"
        WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\RabbitHole" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
        WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\RabbitHole" "NoModify" 1
        WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\RabbitHole" "NoRepair" 1
    ${EndIf}
SectionEnd

!macro WorkbenchStopped prefix
Function ${prefix}CheckWorkbenchStopped
    System::Call 'kernel32::OpenMutexW(i 0x100000, i 0, w "Local\RabbitHole.Workbench") p.r0'
    ${If} $0 P<> 0
        System::Call 'kernel32::CloseHandle(p r0)'
        MessageBox MB_ICONSTOP "Choose Stop workbench from the RABBIT//HOLE tray icon, then try again." /SD IDOK
        SetErrorLevel 1
        Abort
    ${EndIf}
FunctionEnd
!macroend
!insertmacro WorkbenchStopped ""
!insertmacro WorkbenchStopped "un."

Section "Uninstall"
    Call un.CheckWorkbenchStopped
    SetShellVarContext current
    Delete "$SMPROGRAMS\RABBIT-HOLE\RABBIT-HOLE.lnk"
    Delete "$SMPROGRAMS\RABBIT-HOLE\RABBIT-HOLE (LAN).lnk"
    RMDir "$SMPROGRAMS\RABBIT-HOLE"
    RMDir /r "$INSTDIR\app"
    Delete "$INSTDIR\RabbitHole.exe"
    Delete "$INSTDIR\RabbitHole.ico"
    Delete "$INSTDIR\Uninstall.exe"
    RMDir "$INSTDIR"
    DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\RabbitHole"
SectionEnd
