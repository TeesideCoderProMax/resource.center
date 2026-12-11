import {
  Body,
  Button,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Link,
  Preview,
  Section,
  Text,
} from "@react-email/components";
import type { ReactNode } from "react";
import { lightBrand as c } from "../theme";

export type BadgeTone = "primary" | "good" | "danger";

export interface DetailRow {
  label: string;
  value: string;
}

export interface EmailLayoutProps {
  preview: string;
  badge: string;
  tone: BadgeTone;
  heading: string;
  greeting?: string;
  intro: string;
  details: DetailRow[];
  ctaLabel: string;
  ctaHref: string;
  footnote?: ReactNode;
}

function toneStyles(tone: BadgeTone) {
  if (tone === "danger") {
    return {
      accent: c.errBorder,
      badgeBg: c.errBg,
      badgeColor: c.err,
      badgeBorder: c.errBorder,
      buttonBg: c.errBorder,
    };
  }
  if (tone === "good") {
    return {
      accent: c.primary,
      badgeBg: c.goodBg,
      badgeColor: c.good,
      badgeBorder: c.goodBorder,
      buttonBg: c.primary,
    };
  }
  return {
    accent: c.primary,
    badgeBg: c.primarySoft,
    badgeColor: c.onPrimarySoft,
    badgeBorder: c.primary,
    buttonBg: c.primary,
  };
}

export function EmailLayout({
  preview,
  badge,
  tone,
  heading,
  greeting = "Hi {{recipient_name}},",
  intro,
  details,
  ctaLabel,
  ctaHref,
  footnote,
}: EmailLayoutProps) {
  const t = toneStyles(tone);

  return (
    <Html lang="en">
      <Head />
      <Preview>{preview}</Preview>
      <Body
        style={{
          margin: 0,
          padding: "32px 16px",
          backgroundColor: c.bg,
          color: c.text,
          fontFamily: c.fontSans,
        }}
      >
        <Container
          style={{
            maxWidth: "560px",
            margin: "0 auto",
            backgroundColor: c.surface,
            border: `1px solid ${c.border}`,
            borderTop: `4px solid ${t.accent}`,
            borderRadius: "14px",
            overflow: "hidden",
          }}
        >
          <Section style={{ padding: "24px 28px 16px" }}>
            <Text
              style={{
                margin: 0,
                fontFamily: c.fontBrand,
                fontSize: "18px",
                fontWeight: 700,
                letterSpacing: "-0.02em",
                color: c.brandStart,
              }}
            >
              Resource Center{" "}
              <span style={{ color: c.primary, fontWeight: 600 }}>• Campus Device Hub</span>
            </Text>
          </Section>

          <Hr style={{ borderColor: c.borderSoft, margin: 0 }} />

          <Section style={{ padding: "24px 28px 28px" }}>
            <Text
              style={{
                display: "inline-block",
                margin: "0 0 16px",
                padding: "4px 12px",
                borderRadius: "999px",
                backgroundColor: t.badgeBg,
                border: `1px solid ${t.badgeBorder}`,
                color: t.badgeColor,
                fontSize: "12px",
                fontWeight: 700,
                letterSpacing: "0.02em",
                textTransform: "uppercase",
              }}
            >
              {badge}
            </Text>

            <Heading
              as="h1"
              style={{
                margin: "0 0 12px",
                fontSize: "22px",
                lineHeight: "1.25",
                fontWeight: 700,
                color: c.text,
                letterSpacing: "-0.015em",
              }}
            >
              {heading}
            </Heading>

            <Text
              style={{
                margin: "0 0 8px",
                fontSize: "15px",
                lineHeight: "1.6",
                color: c.text,
                fontWeight: 600,
              }}
            >
              {greeting}
            </Text>

            <Text
              style={{
                margin: "0 0 20px",
                fontSize: "15px",
                lineHeight: "1.6",
                color: c.muted,
              }}
            >
              {intro}
            </Text>

            <Section
              style={{
                backgroundColor: c.surfaceLow,
                border: `1px solid ${c.borderSoft}`,
                borderRadius: "10px",
                padding: "16px 18px",
                marginBottom: "24px",
              }}
            >
              {details.map((row, idx) => (
                <Text
                  key={row.label}
                  style={{
                    margin: idx === details.length - 1 ? "0" : "0 0 10px",
                    fontSize: "14px",
                    lineHeight: "1.5",
                    color: c.text,
                  }}
                >
                  <span
                    style={{
                      color: c.secondary,
                      fontWeight: 600,
                      display: "inline-block",
                      minWidth: "128px",
                    }}
                  >
                    {row.label}:
                  </span>{" "}
                  <strong>{row.value}</strong>
                </Text>
              ))}
            </Section>

            <Button
              href={ctaHref}
              style={{
                display: "inline-block",
                backgroundColor: t.buttonBg,
                color: c.onPrimary,
                fontSize: "14px",
                fontWeight: 600,
                textDecoration: "none",
                padding: "12px 22px",
                borderRadius: "8px",
              }}
            >
              {ctaLabel}
            </Button>

            {footnote ? (
              <Text
                style={{
                  margin: "18px 0 0",
                  fontSize: "13px",
                  lineHeight: "1.5",
                  color: c.secondary,
                }}
              >
                {footnote}
              </Text>
            ) : null}
          </Section>

          <Hr style={{ borderColor: c.borderSoft, margin: 0 }} />

          <Section style={{ padding: "16px 28px 20px", backgroundColor: c.surfaceLow }}>
            <Text
              style={{
                margin: "0 0 6px",
                fontSize: "12px",
                lineHeight: "1.5",
                color: c.secondary,
              }}
            >
              Sent by Resource Center •{" "}
              <Link href="{{action_url}}" style={{ color: c.primary, textDecoration: "underline" }}>
                Open Campus Device Hub
              </Link>
            </Text>
            <Text
              style={{
                margin: 0,
                fontSize: "11px",
                lineHeight: "1.4",
                color: c.secondary,
              }}
            >
              Ref: {"{{event_id}}"} • Correlation: {"{{correlation_id}}"}
            </Text>
          </Section>
        </Container>
      </Body>
    </Html>
  );
}
