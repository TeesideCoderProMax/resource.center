use chrono::{DateTime, Utc};
use rc_shared::{
    NotificationRequestV1, EVENT_TYPE_AVAILABILITY_REQUESTED, EVENT_TYPE_COLLECTION_RECORDED,
    EVENT_TYPE_OVERDUE_REMINDER, EVENT_TYPE_RESERVATION_CREATED, EVENT_TYPE_RETURN_RECORDED,
};

const TPL_RESERVATION: &str = include_str!("../templates/reservation_confirmed.html");
const TPL_COLLECTION: &str = include_str!("../templates/collection_confirmed.html");
const TPL_RETURN: &str = include_str!("../templates/return_confirmed.html");
const TPL_AVAILABILITY: &str = include_str!("../templates/availability_alert.html");
const TPL_OVERDUE: &str = include_str!("../templates/overdue_reminder.html");

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RenderedEmail {
    pub subject: String,
    pub html: String,
    pub text: String,
}

fn escape_html(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn recipient_first_name(email: &str) -> String {
    let local = email.split('@').next().unwrap_or("").trim();
    let token = local
        .split(['.', '_', '-', '+'])
        .find(|part| !part.is_empty())
        .unwrap_or("");
    let mut chars = token.chars();
    match chars.next() {
        Some(first) if first.is_alphabetic() => {
            let mut name = first.to_uppercase().to_string();
            name.push_str(&chars.as_str().to_lowercase());
            name
        }
        _ => "there".to_string(),
    }
}

fn fmt_dt(dt: Option<DateTime<Utc>>) -> String {
    match dt {
        Some(ts) => ts.format("%Y-%m-%d %H:%M UTC").to_string(),
        None => "See your loans page".to_string(),
    }
}

fn substitute(template: &str, pairs: &[(&str, &str)]) -> String {
    let mut out = template.to_string();
    for (key, value) in pairs {
        out = out.replace(key, &escape_html(value));
    }
    out
}

pub fn render_email(request: &NotificationRequestV1, app_base_url: &str) -> RenderedEmail {
    let base = app_base_url.trim_end_matches('/');
    let loans_url = format!("{base}/reservations");
    let catalogue_url = format!("{base}/");

    let name = recipient_first_name(&request.recipient);
    let reservation_id = request
        .reservation_id
        .as_deref()
        .unwrap_or("See your loans page");
    let start_at = fmt_dt(request.start_at);
    let due_at = fmt_dt(request.due_at);

    let (template, subject, action_url, text) = match request.event_type.as_str() {
        EVENT_TYPE_RESERVATION_CREATED => (
            TPL_RESERVATION,
            format!("Reservation confirmed: {}", request.device_model),
            loans_url.as_str(),
            format!(
                "Hi {name},\n\nYour reservation for {} is confirmed.\nReservation ID: {reservation_id}\nLoan starts: {start_at}\nDue back: {due_at}\n\nView your loans: {loans_url}\nRef: {}\n",
                request.device_model, request.event_id
            ),
        ),
        EVENT_TYPE_COLLECTION_RECORDED => (
            TPL_COLLECTION,
            format!("Device collected: {}", request.device_model),
            loans_url.as_str(),
            format!(
                "Hi {name},\n\nStaff have recorded the collection of your {}.\nReservation ID: {reservation_id}\nDue back: {due_at}\n\nView your loans: {loans_url}\nRef: {}\n",
                request.device_model, request.event_id
            ),
        ),
        EVENT_TYPE_RETURN_RECORDED => (
            TPL_RETURN,
            format!("Device returned: {}", request.device_model),
            catalogue_url.as_str(),
            format!(
                "Hi {name},\n\nThanks for returning your {}.\nReservation ID: {reservation_id}\n\nBrowse catalogue: {catalogue_url}\nRef: {}\n",
                request.device_model, request.event_id
            ),
        ),
        EVENT_TYPE_OVERDUE_REMINDER => (
            TPL_OVERDUE,
            format!("Action required: {} is overdue", request.device_model),
            loans_url.as_str(),
            format!(
                "Hi {name},\n\nYour {} loan is overdue (was due {due_at}). Please return it to the Resource Center desk as soon as possible.\nReservation ID: {reservation_id}\n\nView your loans: {loans_url}\nRef: {}\n",
                request.device_model, request.event_id
            ),
        ),
        EVENT_TYPE_AVAILABILITY_REQUESTED => (
            TPL_AVAILABILITY,
            format!("Now available: {}", request.device_model),
            catalogue_url.as_str(),
            format!(
                "Hi {name},\n\nGood news! A {} is now back in stock at the Resource Center.\n\nReserve now: {catalogue_url}\nRef: {}\n",
                request.device_model, request.event_id
            ),
        ),
        other => (
            TPL_AVAILABILITY,
            format!("Resource Center: {} ({})", other, request.device_model),
            catalogue_url.as_str(),
            format!(
                "Hi {name},\n\nNotification {other} for {}.\nRef: {}\n",
                request.device_model, request.event_id
            ),
        ),
    };

    let html = substitute(
        template,
        &[
            ("{{recipient_name}}", &name),
            ("{{device_model}}", &request.device_model),
            ("{{reservation_id}}", reservation_id),
            ("{{start_at}}", &start_at),
            ("{{due_at}}", &due_at),
            ("{{action_url}}", action_url),
            ("{{event_id}}", &request.event_id),
            ("{{correlation_id}}", &request.correlation_id),
        ],
    );

    RenderedEmail {
        subject,
        html,
        text,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;
    use rc_shared::CONTRACT_VERSION_V1;

    fn sample(event_type: &str) -> NotificationRequestV1 {
        let start = Utc.with_ymd_and_hms(2026, 12, 11, 14, 0, 0).unwrap();
        let due = Utc.with_ymd_and_hms(2026, 12, 13, 14, 0, 0).unwrap();
        NotificationRequestV1 {
            event_id: "evt-test-1".to_string(),
            event_type: event_type.to_string(),
            version: CONTRACT_VERSION_V1,
            occurred_at: start,
            correlation_id: "corr-test-1".to_string(),
            recipient: "afonso.caboz@gmail.com".to_string(),
            device_model: "MacBook Air M3".to_string(),
            reservation_id: Some("res-123".to_string()),
            start_at: Some(start),
            due_at: Some(due),
            synthetic_probe: None,
        }
    }

    #[test]
    fn renders_all_five_react_email_templates_with_light_brand_colors() {
        for (event_type, expected_subject) in [
            (
                EVENT_TYPE_RESERVATION_CREATED,
                "Reservation confirmed: MacBook Air M3",
            ),
            (
                EVENT_TYPE_COLLECTION_RECORDED,
                "Device collected: MacBook Air M3",
            ),
            (
                EVENT_TYPE_RETURN_RECORDED,
                "Device returned: MacBook Air M3",
            ),
            (
                EVENT_TYPE_AVAILABILITY_REQUESTED,
                "Now available: MacBook Air M3",
            ),
            (
                EVENT_TYPE_OVERDUE_REMINDER,
                "Action required: MacBook Air M3 is overdue",
            ),
        ] {
            let rendered = render_email(&sample(event_type), "https://maistempo.me");
            assert_eq!(rendered.subject, expected_subject);
            assert!(rendered.html.contains("Hi Afonso,"));
            assert!(rendered.html.contains("MacBook Air M3"));
            assert!(rendered.html.contains("#f8fafc"));
            assert!(rendered.html.contains("#1d4ed8"));
            assert!(!rendered.html.contains("{{"));
            assert!(rendered.text.contains("Hi Afonso,"));
        }
    }

    #[test]
    fn html_escapes_dynamic_fields() {
        let mut req = sample(EVENT_TYPE_RESERVATION_CREATED);
        req.device_model = "<script>alert('xss')</script>".to_string();
        let rendered = render_email(&req, "https://maistempo.me");
        assert!(!rendered.html.contains("<script>"));
        assert!(rendered
            .html
            .contains("&lt;script&gt;alert(&#39;xss&#39;)&lt;/script&gt;"));
    }
}
