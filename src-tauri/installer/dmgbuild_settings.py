import os

app_path = defines.get("app_path", "KananaGom.app")
app_name = os.path.basename(app_path)
bg_path = defines.get("background", "src-tauri/installer/dmg-background.png")
icon_path = defines.get("icon", "src-tauri/icons/icon.icns")

format = "UDZO"
files = [app_path]
symlinks = {"Applications": "/Applications"}
icon = icon_path if os.path.exists(icon_path) else None

background = bg_path
window_rect = ((200, 140), (660, 400))
default_view = "icon-view"
show_status_bar = False
show_tab_view = False
show_toolbar = False
show_pathbar = False
show_sidebar = False
sidebar_width = 180

icon_size = 104
text_size = 13
icon_locations = {
    app_name: (180, 212),
    "Applications": (480, 212),
}
