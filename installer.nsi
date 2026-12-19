Unicode true
!include "MUI2.nsh"
Name "WAVEGRAB"
OutFile "WAVEGRAB-Setup-1.4.0.exe"
InstallDir "$LOCALAPPDATA\Programs\WAVEGRAB"
InstallDirRegKey HKCU "Software\WAVEGRAB" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
!define MUI_ICON "icon.ico"
!define MUI_UNICON "icon.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\WAVEGRAB.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Open WAVEGRAB now"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
VIProductVersion "1.4.0.0"
VIAddVersionKey "ProductName" "WAVEGRAB"
VIAddVersionKey "FileDescription" "WAVEGRAB Setup"
VIAddVersionKey "CompanyName" "Fabian Lewis"
VIAddVersionKey "FileVersion" "1.4.0"
VIAddVersionKey "LegalCopyright" "Fabian Lewis"
Section "Install"
  SetOutPath "$INSTDIR"
  File /r "dist/win-unpacked/*"
  WriteUninstaller "$INSTDIR\Uninstall WAVEGRAB.exe"
  CreateShortCut "$DESKTOP\WAVEGRAB.lnk" "$INSTDIR\WAVEGRAB.exe" "" "$INSTDIR\wavegrab.ico"
  CreateDirectory "$SMPROGRAMS\WAVEGRAB"
  CreateShortCut "$SMPROGRAMS\WAVEGRAB\WAVEGRAB.lnk" "$INSTDIR\WAVEGRAB.exe" "" "$INSTDIR\wavegrab.ico"
  CreateShortCut "$SMPROGRAMS\WAVEGRAB\Uninstall WAVEGRAB.lnk" "$INSTDIR\Uninstall WAVEGRAB.exe"
  WriteRegStr HKCU "Software\WAVEGRAB" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\WAVEGRAB" "DisplayName" "WAVEGRAB"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\WAVEGRAB" "DisplayIcon" "$INSTDIR\wavegrab.ico"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\WAVEGRAB" "DisplayVersion" "1.4.0"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\WAVEGRAB" "Publisher" "Fabian Lewis"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\WAVEGRAB" "UninstallString" '"$INSTDIR\Uninstall WAVEGRAB.exe"'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\WAVEGRAB" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\WAVEGRAB" "NoRepair" 1
SectionEnd
Section "Uninstall"
  Delete "$DESKTOP\WAVEGRAB.lnk"
  RMDir /r "$SMPROGRAMS\WAVEGRAB"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\WAVEGRAB"
  DeleteRegKey HKCU "Software\WAVEGRAB"
SectionEnd
