import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { JwtModule } from '@nestjs/jwt';
import { VerificationService } from './verification.service';
import { VerificationResolver } from './verification.resolver';
import { SmsService } from '../../libs/sms/sms.service';
import { MailService } from '../../libs/mail/mail.service';
import { EmailVerificationService } from './emailVerification.service';
import PhoneVerificationSchema from '../../schema/PhoneVerification.model';
import MemberSchema from '../../schema/Member.model';

@Module({
	imports: [
		MongooseModule.forFeature([
			{ name: 'PhoneVerification', schema: PhoneVerificationSchema },
			// email verification flips a flag on the member it was issued for
			{ name: 'Member', schema: MemberSchema },
		]),
		// same secret as the access token, but tickets carry purpose:'phone_verification'
		// and a 15-minute life, so one can never be used as the other
		JwtModule.register({ secret: `${process.env.SECRET_TOKEN}` }),
	],
	providers: [VerificationService, VerificationResolver, SmsService, MailService, EmailVerificationService],
	exports: [VerificationService, EmailVerificationService],
})
export class VerificationModule {}
