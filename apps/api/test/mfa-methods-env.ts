// Imported first by the two-step methods suite: SMS codes go to a stand-in for Twilio (started in the suite) on this port.
process.env.SMS_PROVIDER = 'twilio';
process.env.TWILIO_ACCOUNT_SID = 'AC_test_account';
process.env.TWILIO_AUTH_TOKEN = 'test-auth-token-0123456789';
process.env.TWILIO_FROM = '+15005550006';
process.env.TWILIO_API_URL = 'http://127.0.0.1:47816';
