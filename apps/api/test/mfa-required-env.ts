// Imported first by the MFA suite: turns on the role requirement before the app module reads its environment.
process.env.MFA_REQUIRED_ROLES = 'org_owner,org_admin,finance';
