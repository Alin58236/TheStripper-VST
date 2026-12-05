; Inno Setup 6 script for The Stripper.
; Build:  ISCC /DAppVersion=1.0.0 installer\windows\TheStripper.iss   (needs dist\The Stripper.amxd)
; Output: dist\TheStripper-<version>-Windows-Setup.exe
;
; The default install folder is the "Presets\Audio Effects\Max Audio Effect" folder of the
; Ableton User Library, read from the newest %APPDATA%\Ableton\Live *\Preferences\Library.cfg.
; Known limitation: Library.cfg is UTF-8 and is read as ANSI text, so a User Library path with
; non-ASCII characters is not detected; the Documents fallback is offered instead and the user
; can pick the right folder with Browse.
;
; This file is ASCII-only on purpose: Inno Setup reads BOM-less scripts as ANSI.

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif

[Setup]
AppId={{54617E5B-5763-44CB-8274-7265CDF06BD7}
AppName=The Stripper
AppVersion={#AppVersion}
AppPublisher=Alin Stoia
AppPublisherURL=https://github.com/Alin58236/TheStripper-VST
DefaultDirName={code:DetectDeviceDir}
UsePreviousAppDir=yes
DisableDirPage=no
DisableProgramGroupPage=yes
AppendDefaultDirName=no
DirExistsWarning=no
PrivilegesRequired=lowest
Uninstallable=yes
UninstallDisplayName=The Stripper (Max for Live device)
OutputDir=..\..\dist
OutputBaseFilename=TheStripper-{#AppVersion}-Windows-Setup
Compression=lzma2
SolidCompression=yes
WizardStyle=modern

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Messages]
SelectDirLabel3=Setup will install [name] into the following folder. This is your Ableton User Library (read from Live's settings) when one is found.
SelectDirBrowseLabel=To continue, click Next. To install into a different folder, click Browse.

[Files]
Source: "..\..\dist\The Stripper.amxd"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\..\LICENSE"; DestDir: "{app}"; DestName: "The Stripper LICENSE.txt"; Flags: ignoreversion

[Code]
const
  DeviceSubDir = '\Presets\Audio Effects\Max Audio Effect';

type
  TFileTimeValue = record
    Low: Cardinal;
    High: Cardinal;
  end;

{ Last-write FILETIME of a file, from FindFirst's TFindRec. Returns False when it cannot be read. }
function GetWriteTime(const FileName: String; var WriteTime: TFileTimeValue): Boolean;
var
  Rec: TFindRec;
begin
  Result := FindFirst(FileName, Rec);
  if Result then
  begin
    WriteTime.Low := Rec.LastWriteTime.dwLowDateTime;
    WriteTime.High := Rec.LastWriteTime.dwHighDateTime;
    FindClose(Rec);
  end;
end;

function IsNewer(const A, B: TFileTimeValue): Boolean;
begin
  Result := (A.High > B.High) or ((A.High = B.High) and (A.Low > B.Low));
end;

{ Value of the first <Tag Value="..."/> element, with XML entities decoded. '' if absent. }
function ReadXmlValue(const Content, Tag: String): String;
var
  Marker, Rest: String;
  StartPos, EndPos: Integer;
begin
  Result := '';
  Marker := '<' + Tag + ' Value="';
  StartPos := Pos(Marker, Content);
  if StartPos = 0 then
    Exit;
  Rest := Copy(Content, StartPos + Length(Marker), Length(Content));
  EndPos := Pos('"', Rest);
  if EndPos = 0 then
    Exit;
  Result := Copy(Rest, 1, EndPos - 1);
  StringChangeEx(Result, '&quot;', '"', True);
  StringChangeEx(Result, '&apos;', '''', True);
  StringChangeEx(Result, '&lt;', '<', True);
  StringChangeEx(Result, '&gt;', '>', True);
  StringChangeEx(Result, '&amp;', '&', True);
end;

{ Path of the newest Live *\Preferences\Library.cfg, or '' when there is none. }
function FindNewestLibraryCfg: String;
var
  FindRec: TFindRec;
  Base, Candidate: String;
  BestTime, CandidateTime: TFileTimeValue;
  HaveBest: Boolean;
begin
  Result := '';
  HaveBest := False;
  Base := ExpandConstant('{userappdata}') + '\Ableton\';
  if FindFirst(Base + 'Live *', FindRec) then
  begin
    try
      repeat
        Candidate := Base + FindRec.Name + '\Preferences\Library.cfg';
        if FileExists(Candidate) and GetWriteTime(Candidate, CandidateTime) then
        begin
          if (not HaveBest) or IsNewer(CandidateTime, BestTime) then
          begin
            BestTime := CandidateTime;
            Result := Candidate;
            HaveBest := True;
          end;
        end;
      until not FindNext(FindRec);
    finally
      FindClose(FindRec);
    end;
  end;
end;

{ User Library folder from Live's Library.cfg, or '' when it cannot be determined. }
function DetectUserLibrary: String;
var
  CfgPath, ProjectPath, ProjectName: String;
  Raw: AnsiString;
  Content: String;
begin
  Result := '';
  CfgPath := FindNewestLibraryCfg;
  if (CfgPath = '') or (not LoadStringFromFile(CfgPath, Raw)) then
    Exit;
  Content := Raw;
  ProjectPath := ReadXmlValue(Content, 'ProjectPath');
  ProjectName := ReadXmlValue(Content, 'ProjectName');
  StringChangeEx(ProjectPath, '/', '\', True);
  while (Length(ProjectPath) > 3) and (ProjectPath[Length(ProjectPath)] = '\') do
    Delete(ProjectPath, Length(ProjectPath), 1);
  if ProjectName = '' then
    ProjectName := 'User Library';
  { A mangled non-ASCII path will not exist, which sends us to the fallback. }
  if (ProjectPath <> '') and DirExists(ProjectPath) then
    Result := ProjectPath + '\' + ProjectName;
end;

function DetectDeviceDir(Param: String): String;
var
  UserLibrary: String;
begin
  UserLibrary := DetectUserLibrary;
  if UserLibrary = '' then
    UserLibrary := ExpandConstant('{userdocs}') + '\Ableton\User Library';
  Result := UserLibrary + DeviceSubDir;
end;

procedure CurPageChanged(CurPageID: Integer);
var
  Gap, FinishText: String;
begin
  if CurPageID = wpFinished then
  begin
    Gap := #13#10 + #13#10;
    FinishText := 'The Stripper was installed to:' + Gap + WizardDirValue + Gap;
    FinishText := FinishText + 'Restart Live or refresh the browser, then find it under Audio Effects > Max Audio Effect.';
    FinishText := FinishText + Gap + 'To uninstall, use Apps & features in Windows Settings.';
    WizardForm.FinishedLabel.Caption := FinishText;
  end;
end;
