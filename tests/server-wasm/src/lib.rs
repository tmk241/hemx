use hemplate::Hemplate;
use hemx::Effect;

#[hemx::surface]
pub mod ui {}

#[derive(Hemplate)]
pub struct Room {
    pub count: i32,
}

#[derive(Hemplate)]
pub struct CounterView {
    pub count: i32,
}

pub fn render_page(count: i32) -> hemx::Html {
    ui::render(&Room { count })
}

pub fn update_counter(count: i32) -> Effect {
    ui::room::put(ui::room::advanced::slots::counter, &CounterView { count })
}

/// What an adapter without Axum (a Worker, a service worker) asks the
/// protocol about a submission: the handle to run, if this build rendered the
/// form and the request wants effects.
pub fn enhanced_handle(accept: &str, body: &[u8]) -> Option<u32> {
    let submission = hemx::interaction::Submission::parse_urlencoded(body).ok()?;
    submission.require_build(ui::BUILD_FINGERPRINT).ok()?;
    hemx::interaction::accepts_effects([accept]).then(|| submission.handle_id())
}
