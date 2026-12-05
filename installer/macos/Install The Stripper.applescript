-- Installer for The Stripper (Max for Live device).
-- Compiled with: osacompile -o "Install The Stripper.app" "Install The Stripper.applescript"
-- The packaging step copies "The Stripper.amxd" and "detect-user-library.sh" into the app's
-- Contents/Resources, which is where this script looks for them.
-- Kept ASCII-only: non-ASCII characters are built with `character id`.

on run
	set ellipsis to character id 8230
	set arrow to character id 8594
	set appTitle to "The Stripper"
	set chooseLabel to "Choose Folder" & ellipsis

	set appPath to POSIX path of (path to me)
	if appPath does not end with "/" then set appPath to appPath & "/"
	set resourcesPath to appPath & "Contents/Resources/"
	set deviceSource to resourcesPath & "The Stripper.amxd"
	set detectScript to resourcesPath & "detect-user-library.sh"

	try
		do shell script "test -f " & quoted form of deviceSource
		do shell script "test -f " & quoted form of detectScript
	on error
		display dialog "This installer is incomplete: The Stripper.amxd or the detection script is missing from the app. Please download the installer again." with title appTitle buttons {"OK"} default button "OK" with icon stop
		return
	end try

	set targetFolder to do shell script "/bin/sh " & quoted form of detectScript

	repeat
		set answer to display dialog "Install The Stripper to:" & return & return & targetFolder with title appTitle buttons {"Cancel", chooseLabel, "Install"} default button "Install" cancel button "Cancel" with icon note
		if button returned of answer is "Install" then exit repeat

		try
			set chosen to choose folder with prompt "Choose the folder to install The Stripper.amxd into:"
			set targetFolder to POSIX path of chosen
		on error number errNum
			if errNum is not -128 then error number errNum
		end try
	end repeat

	try
		do shell script "mkdir -p " & quoted form of targetFolder
		do shell script "ditto " & quoted form of deviceSource & " " & quoted form of (targetFolder & "/The Stripper.amxd")
	on error errMsg
		display dialog "The installation failed:" & return & return & errMsg with title appTitle buttons {"OK"} default button "OK" with icon stop
		return
	end try

	display dialog "The Stripper was installed to:" & return & return & targetFolder & return & return & "Restart Live or refresh the browser, then find it under Audio Effects " & arrow & " Max Audio Effect." with title appTitle buttons {"Done"} default button "Done" with icon note
end run
