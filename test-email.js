const assert = require('assert');
const Drive = require('./models/Drive');
const {
  escapeHtml,
  getSmtpConfig,
  getEmailStatus,
  buildDriveNotificationEmail,
  notifyStudentsOfApprovedDrive
} = require('./services/emailService');

async function runTests() {
  console.log('--- PDMS Email Notification Tests ---');

  // 1. Drive schema defaults for notification tracking
  const drive = new Drive({
    company: '507f1f77bcf86cd799439011',
    companyName: 'Acme <Corp>',
    jobRole: 'Software Engineer',
    package: '12 LPA',
    jobDescription: 'Build scalable APIs & microservices.\n<script>alert(1)</script>',
    eligibleBranches: ['CSE', 'IT'],
    minimumCgpa: 7.5,
    driveDate: new Date('2026-12-20T09:00:00Z'),
    applicationDeadline: new Date('2026-12-18T18:00:00Z')
  });

  assert.strictEqual(drive.status, 'Pending');
  assert.strictEqual(drive.notificationSent, false);
  assert.strictEqual(drive.notifiedAt, null);
  console.log('✓ Drive schema defaults verified (notificationSent=false, notifiedAt=null).');

  // 2. HTML escaping and email template content
  assert.strictEqual(escapeHtml('<script>"test" & \'x\'</script>'), '&lt;script&gt;&quot;test&quot; &amp; &#39;x&#39;&lt;/script&gt;');

  const mail = buildDriveNotificationEmail(
    drive,
    { name: 'Alice & Bob', email: 'alice@example.com' },
    'https://pdms.example.com/'
  );
  assert.strictEqual(mail.to, 'alice@example.com');
  assert.strictEqual(mail.subject, 'New Placement Drive: Acme <Corp> - Software Engineer');
  assert.ok(mail.text.includes('https://pdms.example.com/student.html'));
  assert.ok(mail.html.includes('Acme &lt;Corp&gt;'));
  assert.ok(mail.html.includes('Alice &amp; Bob'));
  assert.ok(!mail.html.includes('<script>alert(1)</script>'));
  assert.ok(mail.html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  console.log('✓ Email template building & HTML escaping verified.');

  // 3. No registered students
  const emptyRes = await notifyStudentsOfApprovedDrive(drive, []);
  assert.strictEqual(emptyRes.totalStudents, 0);
  assert.strictEqual(emptyRes.sentCount, 0);
  assert.strictEqual(emptyRes.failedCount, 0);
  console.log('✓ Empty student list handled cleanly.');

  // 4. Mock transport dispatch for multiple students
  const originalEnv = {
    SMTP_HOST: process.env.SMTP_HOST,
    SMTP_SERVICE: process.env.SMTP_SERVICE,
    SMTP_USER: process.env.SMTP_USER,
    SMTP_PASS: process.env.SMTP_PASS
  };
  delete process.env.SMTP_HOST;
  delete process.env.SMTP_SERVICE;
  delete process.env.SMTP_USER;
  delete process.env.SMTP_PASS;

  try {
    const mockRes = await notifyStudentsOfApprovedDrive(drive, [
      { name: 'Student One', email: 'one@example.com' },
      { name: 'Student Two', email: 'two@example.com' },
      { name: 'Missing Email', email: '' }
    ]);
    assert.strictEqual(mockRes.mode, 'mock');
    assert.strictEqual(mockRes.totalStudents, 2);
    assert.strictEqual(mockRes.sentCount, 2);
    assert.strictEqual(mockRes.failedCount, 0);
    console.log('✓ Mock Nodemailer dispatch verified for all registered students.');
  } finally {
    Object.entries(originalEnv).forEach(([k, v]) => {
      if (v !== undefined) process.env[k] = v;
    });
  }

  // 5. Partial failure resilience with custom transporter
  let closed = false;
  const stubTransporter = {
    async sendMail(message) {
      if (message.to === 'fail@example.com') {
        throw new Error('Mailbox unavailable');
      }
      return { messageId: 'ok' };
    },
    close() {
      closed = true;
    }
  };

  const partialRes = await notifyStudentsOfApprovedDrive(
    drive,
    [
      { name: 'Good Student', email: 'good@example.com' },
      { name: 'Bad Student', email: 'fail@example.com' }
    ],
    { transporterOverride: stubTransporter, mode: 'smtp', batchSize: 1 }
  );

  assert.strictEqual(partialRes.totalStudents, 2);
  assert.strictEqual(partialRes.sentCount, 1);
  assert.strictEqual(partialRes.failedCount, 1);
  assert.strictEqual(partialRes.failures.length, 1);
  assert.strictEqual(partialRes.failures[0].email, 'fail@example.com');
  assert.strictEqual(closed, true);
  console.log('✓ Partial failure handling and transporter cleanup verified.');

  // 6. SMTP config normalization & status check
  process.env.SMTP_USER = ' "demo@gmail.com" ';
  process.env.SMTP_PASS = 'abcd efgh ijkl mnop';
  delete process.env.SMTP_HOST;
  delete process.env.SMTP_SERVICE;
  try {
    const cfg = getSmtpConfig();
    assert.strictEqual(cfg.user, 'demo@gmail.com');
    assert.strictEqual(cfg.service, 'gmail');
    assert.strictEqual(cfg.pass, 'abcdefghijklmnop');
    assert.strictEqual(cfg.configured, true);

    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
    const unconfiguredStatus = await getEmailStatus();
    assert.strictEqual(unconfiguredStatus.configured, false);
    assert.strictEqual(unconfiguredStatus.mode, 'mock');
    console.log('✓ SMTP config normalization and status check verified.');
  } finally {
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
    Object.entries(originalEnv).forEach(([k, v]) => {
      if (v !== undefined) process.env[k] = v;
    });
  }

  console.log('\nAll email notification tests passed!');
}

runTests().catch(err => {
  console.error('✗ Test failed:', err);
  process.exit(1);
});
