use std::time::{Duration, Instant};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM},
    UI::WindowsAndMessaging::{
        EnumWindows, GetWindow, GetWindowLongW, GetWindowPlacement, GetWindowTextLengthW,
        GetWindowThreadProcessId, IsWindowVisible, SetWindowPlacement, GWL_EXSTYLE, GWL_STYLE,
        GW_OWNER, WINDOWPLACEMENT, WPF_ASYNCWINDOWPLACEMENT, WS_EX_TOOLWINDOW, WS_MAXIMIZEBOX,
        WS_THICKFRAME,
    },
};

#[derive(Clone, Copy)]
pub(super) struct WindowPlacement(WINDOWPLACEMENT);

impl WindowPlacement {
    pub(super) fn capture(pid: u32) -> Option<Self> {
        main_window(pid).map(|window| Self(window.placement))
    }

    pub(super) fn restore(self, pid: u32, deadline: Instant) -> bool {
        let mut placement = self.0;
        placement.flags |= WPF_ASYNCWINDOWPLACEMENT;

        let mut last_window = None;
        loop {
            let window = main_window(pid).map(|window| window.handle);
            let remaining = deadline.saturating_duration_since(Instant::now());
            if let Some(window) = window {
                // Let the first eligible window settle before posting the placement.
                if (last_window == Some(window) || remaining.is_zero())
                    && window_pid(window) == pid
                    && unsafe { SetWindowPlacement(window, &placement) } != 0
                {
                    return true;
                }
            }
            if remaining.is_zero() {
                return false;
            }
            last_window = window;
            std::thread::sleep(remaining.min(Duration::from_millis(250)));
        }
    }
}

struct MainWindow {
    handle: HWND,
    placement: WINDOWPLACEMENT,
    area: i64,
}

fn window_pid(window: HWND) -> u32 {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(window, &mut pid) };
    pid
}

fn main_window(pid: u32) -> Option<MainWindow> {
    struct Search {
        pid: u32,
        best: Option<MainWindow>,
    }

    unsafe extern "system" fn inspect(window: HWND, data: LPARAM) -> i32 {
        // EnumWindows invokes the callback synchronously with our stack-local search.
        let search = unsafe { &mut *(data as *mut Search) };
        if window_pid(window) != search.pid
            || unsafe { IsWindowVisible(window) } == 0
            || !unsafe { GetWindow(window, GW_OWNER) }.is_null()
            || unsafe { GetWindowLongW(window, GWL_EXSTYLE) } as u32 & WS_EX_TOOLWINDOW != 0
            || unsafe { GetWindowLongW(window, GWL_STYLE) } as u32
                & (WS_THICKFRAME | WS_MAXIMIZEBOX)
                == 0
            || unsafe { GetWindowTextLengthW(window) } == 0
        {
            return 1;
        }

        let mut placement = WINDOWPLACEMENT {
            length: size_of::<WINDOWPLACEMENT>() as u32,
            ..Default::default()
        };
        if unsafe { GetWindowPlacement(window, &mut placement) } != 0 {
            let normal = placement.rcNormalPosition;
            let width = i64::from(normal.right) - i64::from(normal.left);
            let height = i64::from(normal.bottom) - i64::from(normal.top);
            let area = width.saturating_mul(height);
            if width > 0 && height > 0 && search.best.as_ref().is_none_or(|best| area > best.area) {
                search.best = Some(MainWindow {
                    handle: window,
                    placement,
                    area,
                });
            }
        }
        1
    }

    let mut search = Search { pid, best: None };
    unsafe { EnumWindows(Some(inspect), (&mut search as *mut Search) as LPARAM) };
    search.best
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ptr::null_mut;
    use std::time::Duration;
    use windows_sys::Win32::{
        Foundation::HWND,
        UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, GetWindowPlacement, ShowWindow, SW_SHOWMAXIMIZED,
            SW_SHOWNORMAL, WS_CAPTION, WS_EX_NOACTIVATE, WS_OVERLAPPEDWINDOW, WS_POPUP, WS_VISIBLE,
        },
    };

    struct TestWindow(HWND);

    impl TestWindow {
        fn new(style: u32, bounds: [i32; 4]) -> Self {
            let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
            let title: Vec<u16> = "Switcher placement test\0".encode_utf16().collect();
            let [left, top, width, height] = bounds;
            let hwnd = unsafe {
                CreateWindowExW(
                    WS_EX_NOACTIVATE,
                    class.as_ptr(),
                    title.as_ptr(),
                    style,
                    left,
                    top,
                    width,
                    height,
                    null_mut(),
                    null_mut(),
                    null_mut(),
                    null_mut(),
                )
            };
            assert!(!hwnd.is_null(), "failed to create a placement test window");
            Self(hwnd)
        }

        fn placement(&self) -> (u32, [i32; 4]) {
            let mut placement = WINDOWPLACEMENT {
                length: size_of::<WINDOWPLACEMENT>() as u32,
                ..Default::default()
            };
            assert_ne!(unsafe { GetWindowPlacement(self.0, &mut placement) }, 0);
            let rect = placement.rcNormalPosition;
            (
                placement.showCmd,
                [rect.left, rect.top, rect.right, rect.bottom],
            )
        }
    }

    impl Drop for TestWindow {
        fn drop(&mut self) {
            unsafe { DestroyWindow(self.0) };
        }
    }

    #[test]
    fn restores_normal_bounds_and_maximized_state_to_replacement_window() {
        let pid = std::process::id();
        let splash = TestWindow::new(WS_POPUP | WS_CAPTION | WS_VISIBLE, [0, 0, 800, 600]);
        let hidden = TestWindow::new(WS_OVERLAPPEDWINDOW, [0, 0, 800, 600]);
        assert!(WindowPlacement::capture(pid).is_none());
        assert!(WindowPlacement::capture(u32::MAX).is_none());

        for show in [SW_SHOWNORMAL, SW_SHOWMAXIMIZED] {
            let original = TestWindow::new(WS_OVERLAPPEDWINDOW | WS_VISIBLE, [40, 50, 520, 360]);
            unsafe { ShowWindow(original.0, show) };
            let expected = original.placement();
            assert_eq!(expected.0, show as u32);
            let saved =
                WindowPlacement::capture(pid).expect("main window placement should be saved");
            drop(original);
            assert!(!saved.restore(pid, Instant::now()));

            let replacement = TestWindow::new(WS_OVERLAPPEDWINDOW | WS_VISIBLE, [95, 85, 280, 200]);
            assert_ne!(replacement.placement(), expected);
            assert!(saved.restore(pid, Instant::now() + Duration::from_secs(2)));
            assert_eq!(replacement.placement(), expected);
        }

        assert_eq!(splash.placement().0, SW_SHOWNORMAL as u32);
        assert_eq!(hidden.placement().0, SW_SHOWNORMAL as u32);
    }
}
