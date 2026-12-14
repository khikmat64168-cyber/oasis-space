import { Injectable, InternalServerErrorException, Logger } from '@nestjs/common';

/**
 * Outbound email, as a thin adapter rather than a provider SDK.
 *
 * Built to the same contract as SmsService, and for the same reason: it reads
 * its credentials from the environment and refuses to run without them.
 *
 * IT DOES NOT SIMULATE DELIVERY. With MAIL_PROVIDER unset, `isConfigured` is
 * false and `send` throws. Callers surface that as "email verification is
 * unavailable" rather than telling someone a message is on its way that was
 * never sent.
 *
 * Resend is the provider the project is set up for: one HTTPS endpoint, no
 * SDK, 3,000 messages a month on the free tier. The sending domain still has
 * to carry the SPF and DKIM records the provider issues, or the mail lands in
 * spam — that is DNS work, not code, and no adapter can do it.
 */
@Injectable()
export class MailService {
	private readonly logger = new Logger(MailService.name);

	/** 'resend' | undefined */
	private readonly provider = process.env.MAIL_PROVIDER?.trim() || '';
	/** e.g. "Oasis Space <no-reply@oasisspace.org>" — must be a verified domain */
	private readonly from = process.env.MAIL_FROM?.trim() || '';

	public get isConfigured(): boolean {
		if (this.provider === 'resend') return !!(process.env.RESEND_API_KEY && this.from);
		return false;
	}

	/** What is missing, for an operator reading the logs. Never the values. */
	public get missingConfig(): string {
		if (!this.provider) return 'MAIL_PROVIDER is not set (expected "resend")';
		if (this.provider === 'resend') return 'RESEND_API_KEY and MAIL_FROM are required';
		return `Unknown MAIL_PROVIDER "${this.provider}"`;
	}

	/**
	 * Deliver one message. Throws when unconfigured or when the provider
	 * rejects it, so a caller must not record a mail as sent on a throw.
	 */
	public async send(to: string, subject: string, html: string, text: string): Promise<void> {
		if (!this.isConfigured) {
			// the address is masked and the body is never logged: it carries
			// the verification link, which is a credential
			this.logger.warn(`Email not sent to ${maskEmail(to)} — ${this.missingConfig}`);
			throw new InternalServerErrorException('MAIL_NOT_CONFIGURED');
		}
		if (this.provider === 'resend') return this.sendViaResend(to, subject, html, text);
		throw new InternalServerErrorException('MAIL_NOT_CONFIGURED');
	}

	private async sendViaResend(to: string, subject: string, html: string, text: string): Promise<void> {
		const res = await fetch('https://api.resend.com/emails', {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
				'Content-Type': 'application/json',
			},
			body: JSON.stringify({ from: this.from, to: [to], subject, html, text }),
		});
		if (!res.ok) {
			// a provider error can echo the request back; log the status only
			this.logger.error(`Resend rejected a message to ${maskEmail(to)} (HTTP ${res.status})`);
			throw new InternalServerErrorException('MAIL_SEND_FAILED');
		}
	}
}

/** a@b.com → a***@b.com — enough to match a log line to a complaint, no more */
export const maskEmail = (value: string): string => {
	const at = value.indexOf('@');
	if (at < 1) return '***';
	const name = value.slice(0, at);
	return `${name[0]}***${value.slice(at)}`;
};
