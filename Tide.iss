#ifndef MyBuild
#define MyBuild "dist\Tide"
#endif
[Setup]
AppId={{5F2979DC-7A93-4BDA-BBBE-E41580EE7B4F}
AppName=Tide
AppVersion=2.0.0
AppVerName=Tide 2.0
AppPublisher=Tide Paper
DefaultDirName={localappdata}\Programs\Tide
DefaultGroupName=Tide
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
WizardStyle=modern
DisableProgramGroupPage=yes
OutputDir=dist
OutputBaseFilename=Tide-Setup-2.0.0-x64
SetupIconFile=Tide.ico
UninstallDisplayIcon={app}\Tide.exe
Compression=lzma2
SolidCompression=yes
CloseApplications=yes
Uninstallable=not Portable
CreateUninstallRegKey=not Portable
SetupLogging=no
[Languages]
Name: "zh"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"
Name: "en"; MessagesFile: "compiler:Default.isl"
[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"
[Files]
Source: "{#MyBuild}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
[Icons]
Name: "{group}\Tide"; Filename: "{app}\Tide.exe"; Check: not Portable
Name: "{group}\Tide Offline"; Filename: "{app}\Tide.exe"; Parameters: "--offline"; Check: not Portable
Name: "{commondesktop}\Tide 2.0"; Filename: "{app}\Tide.exe"; Tasks: desktopicon; Check: not Portable and IsAdminInstallMode
Name: "{userdesktop}\Tide 2.0"; Filename: "{app}\Tide.exe"; Tasks: desktopicon; Check: not Portable and not IsAdminInstallMode
[Run]
Filename: "{app}\Tide.exe"; Description: "{cm:LaunchProgram,Tide}"; Flags: nowait postinstall skipifsilent
[Code]
function Portable: Boolean;
begin
  Result := ExpandConstant('{param:PORTABLE|0}') = '1';
end;
