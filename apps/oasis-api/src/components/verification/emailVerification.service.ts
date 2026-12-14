import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { JwtService } from '@nestjs/jwt';
import { Model, ObjectId } from 'mongoose';
import { MailService, maskEmail } from '../../libs/mail/mail.service';
import { allowedOrigins } from '../../libs/authConfig';
import { Member } from '../../libs/dto/member/member';
import { T } from '../../libs/types/common';

/** How long a verification link stays usable. */
const LINK_TTL_SECONDS = 60 * 60 * 24;
const LINK_PURPOSE = 'email_verification';
/** One send per address per this many seconds, to stop a resend loop. */
const RESEND_GAP_MS = 60_000;

/**
 * Email address verification: "we created the account, now prove the address
 * is yours".
 *
 * Deliberately NOT the shape phone verification uses. A phone code is entered
 * before the account exists, because the number is the account's identity. An
 * email address here is optional and is used for order updates, so holding up
 * a signup for it would cost more sign-ups than the verification is worth.
 * The account is created either way; the address carries a flag until a link
 * is clicked.
 *
 * The link is a signed token rather than a row in a table. It carries the
 * member id AND the address it was issued for, which is what makes it safe to
 * leave valid for a day: change your address and yesterday's link no longer
 * matches, so it cannot verify the new one.
 */
@Injectable()
export class EmailVerificationService {
	private readonly logger = new Logger(EmailVerificationService.name);
	/** address → last send, in memory: one process, and a missed gap only
	 *  means one extra mail after a restart */
	private readonly lastSent = new Map<string, number>();

	constructor(
		@InjectModel('Member') private readonly memberModel: Model<Member>,
		private readonly mailService: MailService,
		private readonly jwtService: JwtService,
	) {}

	public get available(): boolean {
		return this.mailService.isConfigured;
	}

	/**
	 * Send the verification link, if email is configured at all.
	 *
	 * Signup calls this and does not await a failure: an address that cannot
	 * be mailed must not fail the registration that was otherwise valid. The
	 * member can ask for it again from their profile.
	 */
	public async sendVerification(memberId: ObjectId | string, email: string): Promise<boolean> {
		const address = String(email).trim().toLowerCase();
		if (!address || !this.available) return false;

		const previous = this.lastSent.get(address) ?? 0;
		if (Date.now() - previous < RESEND_GAP_MS) throw new BadRequestException('RESEND_TOO_SOON');

		const token = await this.jwtService.signAsync(
			{ memberId: String(memberId), email: address, purpose: LINK_PURPOSE },
			{ expiresIn: LINK_TTL_SECONDS },
		);
		const link = `${this.clientOrigin()}/account/verify-email?token=${encodeURIComponent(token)}`;

		try {
			await this.mailService.send(
				address,
				'Confirm your email address — Oasis Space',
				html(link),
				text(link),
			);
			this.lastSent.set(address, Date.now());
			return true;
		} catch (err) {
			// logged, never raised to the caller that is registering someone
			this.logger.warn(`Verification mail to ${maskEmail(address)} failed: ${(err as Error).message}`);
			return false;
		}
	}

	/**
	 * Consume a link. Public on purpose — it is opened from a mail client,
	 * often in a browser with no session at all.
	 */
	public async verify(token: string): Promise<Member> {
		if (!token) throw new BadRequestException('INVALID_VERIFICATION_LINK');

		let payload: T;
		try {
			payload = await this.jwtService.verifyAsync(token);
		} catch {
			// expired and forged are the same answer: a link that does not work
			throw new BadRequestException('INVALID_VERIFICATION_LINK');
		}
		// an access token is signed with the same key; the purpose claim is
		// what stops one being presented here
		if (payload?.purpose !== LINK_PURPOSE || !payload?.memberId || !payload?.email) {
			throw new BadRequestException('INVALID_VERIFICATION_LINK');
		}

		/*
		 * Guarded on the address, not just the id. A link issued for an old
		 * address must not verify whatever the member has switched to since,
		 * and re-clicking a used link simply matches nothing and says so.
		 */
		const updated = await this.memberModel
			.findOneAndUpdate(
				{ _id: payload.memberId, memberEmail: payload.email },
				{ $set: { memberEmailVerified: true } },
				{ new: true },
			)
			.exec();

		if (!updated) throw new BadRequestException('VERIFICATION_LINK_NO_LONGER_MATCHES');
		this.logger.log(`Email verified for member ${payload.memberId}`);
		return updated;
	}

	/** Where the link points. The first allowed origin is the client. */
	private clientOrigin(): string {
		return allowedOrigins()[0] ?? 'http://localhost:3011';
	}
}

/* ------------------------------------------------------------------ */

const html = (link: string): string => `<!doctype html>
<html><body style="margin:0;padding:32px;background:#f6f2e9;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;color:#1b1d19">
  <table role="presentation" style="max-width:520px;margin:0 auto;background:#ffffff;border:1px solid #e3ddce;border-radius:14px">
    <tr><td style="padding:36px 36px 28px">
      <p style="margin:0 0 6px;font-size:13px;letter-spacing:3px;text-transform:uppercase;color:#6b8f71">Oasis Space</p>
      <h1 style="margin:0 0 18px;font-size:26px;font-weight:400;color:#1e3a2b">Confirm your email address</h1>
      <p style="margin:0 0 24px;font-size:16px;line-height:1.6;color:#33382f">
        You added this address to your Oasis Space account. Confirm it and we can send you updates about your orders.
      </p>
      <a href="${link}" style="display:inline-block;padding:14px 28px;border-radius:60px;background:#2e5e3a;color:#ffffff;text-decoration:none;font-size:16px;font-weight:500">Confirm my email</a>
      <p style="margin:24px 0 0;font-size:14px;line-height:1.6;color:#6b8f71">
        The link works for 24 hours. If you did not create an Oasis Space account, ignore this message — nothing happens until the link is opened.
      </p>
    </td></tr>
  </table>
</body></html>`;

const text = (link: string): string =>
	[
		'Confirm your email address',
		'',
		'You added this address to your Oasis Space account. Confirm it and we can',
		'send you updates about your orders:',
		'',
		link,
		'',
		'The link works for 24 hours. If you did not create an Oasis Space account,',
		'ignore this message — nothing happens until the link is opened.',
	].join('\n');
