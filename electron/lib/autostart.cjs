// Linux "start at login": Electron's setLoginItemSettings only works on
// Windows/macOS, so Linux gets an XDG autostart entry written by hand.
// Pure helpers only (no electron imports) so tests/*.test.mjs can require them.

const path = require('path');

function autostartFile(homeDir) {
    return path.join(homeDir, '.config', 'autostart', 'chanox2.desktop');
}

// Desktop-spec Exec quoting: a space in the path would otherwise split the command.
function desktopEntry(execPath) {
    const exec = /\s/.test(execPath) ? `"${execPath}"` : execPath;
    return [
        '[Desktop Entry]',
        'Type=Application',
        'Name=ChanoX2',
        'Comment=ChanomHub game launcher',
        `Exec=${exec}`,
        'Terminal=false',
        'X-GNOME-Autostart-enabled=true',
        '',
    ].join('\n');
}

module.exports = { autostartFile, desktopEntry };
