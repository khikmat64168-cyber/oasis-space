import { EmailVerificationService } from './emailVerification.service';
import { maskEmail } from '../../libs/mail/mail.service';

const MEMBER_ID = '6aca3daae55f1b0681bdd453';

/**
 * What an email verification link is allowed to do.
 *
 * The properties under test are the ones a reader cannot see from the screen:
 * that a link names the address it was issued for and stops working when that
 * address changes, that an ordinary access token cannot stand in for one, and
 * that a signup is never failed by a mail provider that is down.
 */
function build(opts: { configured?: boolean; sendThrows?: boolean; updated?: any } = {}) {
	const memberModel: any = {
		findOneAndUpdate: jest.fn().mockReturnValue({
			exec: () => Promise.resolve('updated' in opts ? opts.updated : { _id: MEMBER_ID, memberEmailVerified: true }),
		}),
	};
	const mailService: any = {
		isConfigured: opts.configured ?? true,
		send: jest.fn(opts.sendThrows ? () => Promise.reject(new Error('provider down')) : () => Promise.resolve()),
	};
	const jwtService: any = {
		signAsync: jest.fn().mockResolvedValue('link.jwt'),
		verifyAsync: jest.fn().mockResolvedValue({
			memberId: MEMBER_ID,
			email: 'someone@example.com',
			purpose: 'email_verification',
		}),
	};
	const svc = new EmailVerificationService(memberModel, mailService, jwtService);
	return { svc, memberModel, mailService, jwtService };
}

describe('maskEmail', () => {
	it('keeps the first character and the domain', () => {
		expect(maskEmail('someone@example.com')).toBe('s***@example.com');
		expect(maskEmail('nonsense')).toBe('***');
	});
});

describe('sending the link', () => {
	it('reports unavailable rather than pretending, when no provider is configured', async () => {
		const { svc, mailService } = build({ configured: false });
		await expect(svc.sendVerification(MEMBER_ID, 'someone@example.com')).resolves.toBe(false);
		expect(mailService.send).not.toHaveBeenCalled();
	});

	it('does not raise when the provider fails — a signup must still stand', async () => {
		const { svc } = build({ sendThrows: true });
		await expect(svc.sendVerification(MEMBER_ID, 'someone@example.com')).resolves.toBe(false);
	});

	it('binds the token to the member AND the address', async () => {
		const { svc, jwtService } = build();
		await svc.sendVerification(MEMBER_ID, 'Someone@Example.COM');
		const [claims] = jwtService.signAsync.mock.calls[0];
		expect(claims.memberId).toBe(MEMBER_ID);
		// normalised, so the token matches what signup stored
		expect(claims.email).toBe('someone@example.com');
		expect(claims.purpose).toBe('email_verification');
	});

	it('refuses a second send inside the cooldown', async () => {
		const { svc } = build();
		await svc.sendVerification(MEMBER_ID, 'cooldown@example.com');
		await expect(svc.sendVerification(MEMBER_ID, 'cooldown@example.com')).rejects.toThrow('RESEND_TOO_SOON');
	});
});

describe('consuming the link', () => {
	it('refuses a token that is not a verification link', async () => {
		const { svc, jwtService } = build();
		jwtService.verifyAsync.mockResolvedValueOnce({ memberId: MEMBER_ID }); // e.g. an access token
		await expect(svc.verify('some.jwt')).rejects.toThrow('INVALID_VERIFICATION_LINK');
	});

	it('refuses an empty or unreadable token', async () => {
		const { svc, jwtService } = build();
		await expect(svc.verify('')).rejects.toThrow('INVALID_VERIFICATION_LINK');
		jwtService.verifyAsync.mockRejectedValueOnce(new Error('expired'));
		await expect(svc.verify('old.jwt')).rejects.toThrow('INVALID_VERIFICATION_LINK');
	});

	it('matches on the address as well as the id, so an old link cannot verify a new address', async () => {
		const { svc, memberModel } = build();
		await svc.verify('link.jwt');
		const [filter, update] = memberModel.findOneAndUpdate.mock.calls[0];
		expect(filter._id).toBe(MEMBER_ID);
		expect(filter.memberEmail).toBe('someone@example.com');
		expect(update.$set.memberEmailVerified).toBe(true);
	});

	it('says so when the link no longer matches anything', async () => {
		const { svc } = build({ updated: null });
		await expect(svc.verify('link.jwt')).rejects.toThrow('VERIFICATION_LINK_NO_LONGER_MATCHES');
	});
});
