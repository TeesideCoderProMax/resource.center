import { EmailLayout, type BadgeTone, type DetailRow } from "../components/EmailLayout";

export type NotificationVariant =
  | "reservation"
  | "collection"
  | "return"
  | "availability"
  | "overdue";

interface VariantSpec {
  filename: string;
  preview: string;
  badge: string;
  tone: BadgeTone;
  heading: string;
  intro: string;
  details: DetailRow[];
  ctaLabel: string;
  footnote?: string;
}

export const NOTIFICATION_VARIANTS: Record<NotificationVariant, VariantSpec> = {
  reservation: {
    filename: "reservation_confirmed.html",
    preview: "Your reservation for {{device_model}} is confirmed.",
    badge: "Reservation confirmed",
    tone: "primary",
    heading: "Your device is reserved",
    intro:
      "We have reserved a {{device_model}} for you. Visit the Resource Center desk to collect your device when your loan window starts.",
    details: [
      { label: "Device", value: "{{device_model}}" },
      { label: "Reservation ID", value: "{{reservation_id}}" },
      { label: "Loan starts", value: "{{start_at}}" },
      { label: "Due back", value: "{{due_at}}" },
    ],
    ctaLabel: "View my loans",
    footnote: "Please bring your campus ID when collecting your equipment.",
  },
  collection: {
    filename: "collection_confirmed.html",
    preview: "You have collected {{device_model}}. Due back {{due_at}}.",
    badge: "Device collected",
    tone: "primary",
    heading: "Your loan is now active",
    intro:
      "Staff have recorded the collection of your {{device_model}}. Please return the device on or before the due date below.",
    details: [
      { label: "Device", value: "{{device_model}}" },
      { label: "Reservation ID", value: "{{reservation_id}}" },
      { label: "Due back", value: "{{due_at}}" },
    ],
    ctaLabel: "View my loans",
  },
  return: {
    filename: "return_confirmed.html",
    preview: "Your return of {{device_model}} has been confirmed.",
    badge: "Return confirmed",
    tone: "good",
    heading: "Thanks for returning your device",
    intro:
      "Staff have checked in your {{device_model}} and closed your loan. Thank you for returning it to the Resource Center.",
    details: [
      { label: "Device", value: "{{device_model}}" },
      { label: "Reservation ID", value: "{{reservation_id}}" },
    ],
    ctaLabel: "Browse catalogue",
  },
  availability: {
    filename: "availability_alert.html",
    preview: "{{device_model}} is now back in stock at Resource Center.",
    badge: "Back in stock",
    tone: "good",
    heading: "A unit is now available",
    intro:
      "Good news! A {{device_model}} from your waitlist is now available to reserve. Units are allocated on a first-come, first-served basis.",
    details: [{ label: "Device", value: "{{device_model}}" }],
    ctaLabel: "Reserve now",
  },
  overdue: {
    filename: "overdue_reminder.html",
    preview: "Action required: your {{device_model}} loan is overdue.",
    badge: "Overdue reminder",
    tone: "danger",
    heading: "Please return your overdue device",
    intro:
      "Your {{device_model}} loan has passed its return deadline. Please bring the device back to the Resource Center desk as soon as possible so other students can use it.",
    details: [
      { label: "Device", value: "{{device_model}}" },
      { label: "Reservation ID", value: "{{reservation_id}}" },
      { label: "Was due", value: "{{due_at}}" },
    ],
    ctaLabel: "View my loans",
    footnote: "If you have already returned this device, please contact the Resource Center desk.",
  },
};

export function LoanNotificationEmail({ variant }: { variant: NotificationVariant }) {
  const spec = NOTIFICATION_VARIANTS[variant];
  return (
    <EmailLayout
      preview={spec.preview}
      badge={spec.badge}
      tone={spec.tone}
      heading={spec.heading}
      intro={spec.intro}
      details={spec.details}
      ctaLabel={spec.ctaLabel}
      ctaHref="{{action_url}}"
      footnote={spec.footnote}
    />
  );
}
