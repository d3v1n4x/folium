//! Where the window was when it was closed, and putting it back there.

use serde::{Deserialize, Serialize};
use tauri::{Manager, WebviewWindow};
use windows_sys::Win32::{
    Foundation::{HWND, RECT},
    Graphics::Gdi::{GetMonitorInfoW, MONITOR_DEFAULTTONEAREST, MONITORINFO, MonitorFromRect},
    UI::WindowsAndMessaging::{
        GetWindowPlacement, GetWindowRect, IsIconic, IsZoomed, SWP_NOACTIVATE, SWP_NOZORDER, SetWindowPos,
        WINDOWPLACEMENT, WPF_RESTORETOMAXIMIZED,
    },
};

/// The window's outer rectangle in physical screen pixels. While `maximized` it is the one to restore down to.
#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
pub struct Frame {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub maximized: bool,
}

/// The part of a screen windows can use.
#[derive(Clone, Copy)]
pub struct Area {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

/// How much of the title bar must be on a screen for the window to be taken hold of.
const GRIP: (i32, i32) = (100, 32);

impl Frame {
    /// The same frame if its title bar can be reached on one of the screens; otherwise centred on the first,
    /// no larger than it.
    pub fn on_screen(self, areas: &[Area]) -> Frame {
        let reachable = areas.iter().any(|a| {
            let across = (self.x + self.width).min(a.x + a.width) - self.x.max(a.x);
            // A little above the screen is still in reach: the bar is taller than that.
            across >= GRIP.0.min(self.width) && self.y >= a.y - GRIP.1 / 2 && self.y <= a.y + a.height - GRIP.1
        });
        match areas.first() {
            Some(a) if !reachable => {
                let (width, height) = (self.width.min(a.width), self.height.min(a.height));
                Frame { x: a.x + (a.width - width) / 2, y: a.y + (a.height - height) / 2, width, height, ..self }
            }
            _ => self,
        }
    }
}

fn handle(window: &WebviewWindow) -> Option<HWND> {
    window.hwnd().ok().map(|hwnd| hwnd.0)
}

/// The window as it is now. Maximized or minimized, the size is the one it had before that.
pub fn frame(window: &WebviewWindow) -> Option<Frame> {
    let hwnd = handle(window)?;
    let empty = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    // SAFETY: `hwnd` belongs to a live window, and every pointer is to a local of the type the call writes.
    let (rect, maximized) = unsafe {
        if IsIconic(hwnd) == 0 && IsZoomed(hwnd) == 0 {
            // Not the placement: for a snapped window that still has the size from before snapping.
            let mut rect = empty;
            if GetWindowRect(hwnd, &mut rect) == 0 {
                return None;
            }
            (rect, false)
        } else {
            let mut placement: WINDOWPLACEMENT = std::mem::zeroed();
            placement.length = size_of::<WINDOWPLACEMENT>() as u32;
            if GetWindowPlacement(hwnd, &mut placement) == 0 {
                return None;
            }
            // The placement counts from the work area, which a taskbar at the left or top moves.
            let mut rect = placement.rcNormalPosition;
            let mut monitor: MONITORINFO = std::mem::zeroed();
            monitor.cbSize = size_of::<MONITORINFO>() as u32;
            if GetMonitorInfoW(MonitorFromRect(&rect, MONITOR_DEFAULTTONEAREST), &mut monitor) != 0 {
                let dx = monitor.rcWork.left - monitor.rcMonitor.left;
                let dy = monitor.rcWork.top - monitor.rcMonitor.top;
                rect = RECT { left: rect.left + dx, top: rect.top + dy, right: rect.right + dx, bottom: rect.bottom + dy };
            }
            let maximized = IsZoomed(hwnd) != 0 || placement.flags & WPF_RESTORETOMAXIMIZED != 0;
            (rect, maximized)
        }
    };
    Some(Frame { x: rect.left, y: rect.top, width: rect.right - rect.left, height: rect.bottom - rect.top, maximized })
}

/// Puts a window that is still hidden where `saved` says, then shows it.
pub fn show(window: &WebviewWindow, saved: Option<Frame>) -> tauri::Result<()> {
    if let Some(saved) = saved {
        let app = window.app_handle();
        let primary = app.primary_monitor()?;
        let areas: Vec<Area> = primary
            .into_iter()
            .chain(app.available_monitors()?)
            .map(|m| {
                let area = m.work_area();
                Area {
                    x: area.position.x,
                    y: area.position.y,
                    width: area.size.width as i32,
                    height: area.size.height as i32,
                }
            })
            .collect();
        let f = saved.on_screen(&areas);
        if let Some(hwnd) = handle(window) {
            // Twice: arriving on a screen with another scale factor resizes the window the first time.
            for _ in 0..2 {
                // SAFETY: `hwnd` belongs to a live window.
                unsafe {
                    SetWindowPos(hwnd, std::ptr::null_mut(), f.x, f.y, f.width, f.height, SWP_NOZORDER | SWP_NOACTIVATE);
                }
            }
        }
        if f.maximized {
            window.maximize()?;
        }
    }
    window.show()
}

#[cfg(test)]
mod tests {
    use super::*;

    const MAIN: Area = Area { x: 0, y: 0, width: 1920, height: 1040 };
    const LEFT: Area = Area { x: -1280, y: 0, width: 1280, height: 984 };

    fn frame(x: i32, y: i32) -> Frame {
        Frame { x, y, width: 800, height: 600, maximized: false }
    }

    #[test]
    fn a_frame_in_reach_is_kept() {
        for f in [frame(100, 100), frame(-1000, 50), frame(-7, 0), frame(1820, 1008), frame(-700, -16)] {
            assert_eq!(f.on_screen(&[MAIN, LEFT]), f);
        }
    }

    #[test]
    fn a_frame_off_every_screen_is_centred_on_the_first() {
        // On a screen that is gone, barely showing at a side, below the screen, title bar above it.
        for f in [frame(-1000, 50), frame(1900, 100), frame(100, 1030), frame(100, -300)] {
            assert_eq!(f.on_screen(&[MAIN]), frame(560, 220));
        }
    }

    #[test]
    fn a_moved_frame_fits_the_screen_and_stays_maximized() {
        let big = Frame { x: 4000, y: 0, width: 3000, height: 2000, maximized: true };
        assert_eq!(big.on_screen(&[MAIN]), Frame { x: 0, y: 0, width: 1920, height: 1040, maximized: true });
    }

    #[test]
    fn without_screens_the_frame_is_left_alone() {
        assert_eq!(frame(5000, 5000).on_screen(&[]), frame(5000, 5000));
    }
}
