const nodemailer = require('nodemailer');

const HTML_ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

/**
 * Escapes special HTML characters to prevent injection in email templates.
 */
function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value).replace(/[&<>"']/g, char => HTML_ESCAPE_MAP[char]);
}

/**
 * Formats a date value into a readable UTC/local string for emails.
 */
function formatDate(dateValue, includeTime = false) {
  const date = new Date(dateValue);
  if (Number.isNaN(date.getTime())) return 'TBD';
  const options = includeTime
    ? { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { day: 'numeric', month: 'short', year: 'numeric' };
  return date.toLocaleDateString('en-US', options);
}

function cleanEnv(value) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/^(['"])(.*)\1$/, '$2').trim();
}

/**
 * Resolves normalized SMTP configuration from environment variables.
 */
function getSmtpConfig() {
  const host = cleanEnv(process.env.SMTP_HOST);
  const service = cleanEnv(process.env.SMTP_SERVICE);
  const user = cleanEnv(process.env.SMTP_USER);
  let pass = cleanEnv(process.env.SMTP_PASS);
  const port = parseInt(cleanEnv(process.env.SMTP_PORT), 10) || 587;
  const secureEnv = cleanEnv(process.env.SMTP_SECURE);
  const secure = secureEnv ? secureEnv === 'true' : port === 465;

  const resolvedService = !host && !service && /@gmail\.com$/i.test(user) ? 'gmail' : service;
  const isGmail = resolvedService.toLowerCase() === 'gmail' || host.toLowerCase().includes('gmail');
  if (isGmail && pass && /^[a-z\s]+$/i.test(pass)) {
    // Google displays 16-char App Passwords in 4-character space-separated groups
    pass = pass.replace(/\s+/g, '');
  }

  return {
    host,
    service: resolvedService,
    port,
    secure,
    user,
    pass,
    configured: Boolean(user && pass && (host || resolvedService))
  };
}

/**
 * Creates a Nodemailer transporter from environment configuration, falling back
 * to a local JSON transport when SMTP credentials are not configured.
 */
function createTransporter() {
  const cfg = getSmtpConfig();

  if (cfg.configured) {
    const baseOptions = {
      pool: true,
      maxConnections: 1,
      maxMessages: 100,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
      auth: { user: cfg.user, pass: cfg.pass }
    };

    const transportConfig = cfg.host
      ? { ...baseOptions, host: cfg.host, port: cfg.port, secure: cfg.secure }
      : { ...baseOptions, service: cfg.service };

    return {
      transporter: nodemailer.createTransport(transportConfig),
      mode: 'smtp'
    };
  }

  return {
    transporter: nodemailer.createTransport({ jsonTransport: true }),
    mode: 'mock'
  };
}

/**
 * Checks whether SMTP is configured and verifies connectivity/authentication.
 */
async function getEmailStatus() {
  const cfg = getSmtpConfig();
  if (!cfg.configured) {
    return {
      configured: false,
      mode: 'mock',
      verified: false,
      reason: 'SMTP_USER, SMTP_PASS, and SMTP_HOST (or SMTP_SERVICE) are not set in environment variables.'
    };
  }

  const { transporter } = createTransporter();
  try {
    await transporter.verify();
    return {
      configured: true,
      mode: 'smtp',
      verified: true,
      host: cfg.host || cfg.service,
      port: cfg.host ? cfg.port : undefined,
      user: cfg.user
    };
  } catch (error) {
    return {
      configured: true,
      mode: 'smtp',
      verified: false,
      host: cfg.host || cfg.service,
      port: cfg.host ? cfg.port : undefined,
      user: cfg.user,
      reason: error.message
    };
  } finally {
    if (typeof transporter.close === 'function') {
      transporter.close();
    }
  }
}

/**
 * Builds the email subject, plain-text body, and HTML body for an approved drive.
 */
function buildDriveNotificationEmail(drive, student, appUrl) {
  const portalBase = (appUrl || cleanEnv(process.env.APP_URL) || `http://localhost:${process.env.PORT || 5000}`).replace(/\/+$/, '');
  const studentPortalUrl = `${portalBase}/student.html`;
  const fromAddress = cleanEnv(process.env.SMTP_FROM) || cleanEnv(process.env.SMTP_USER) || 'PDMS Placement Cell <noreply@pdms.local>';

  const branches = Array.isArray(drive.eligibleBranches) && drive.eligibleBranches.length > 0
    ? drive.eligibleBranches.join(', ')
    : 'All Branches';
  const minCgpa = typeof drive.minimumCgpa === 'number' ? drive.minimumCgpa.toFixed(1) : '0.0';
  const driveDateText = formatDate(drive.driveDate, false);
  const deadlineText = formatDate(drive.applicationDeadline, true);
  const description = drive.jobDescription ? drive.jobDescription.trim() : '';

  const subject = `New Placement Drive: ${drive.companyName} - ${drive.jobRole}`;

  const textLines = [
    `Hello ${student.name || 'Student'},`,
    '',
    `A new placement drive has been approved and published on PDMS:`,
    '',
    `Company: ${drive.companyName}`,
    `Role: ${drive.jobRole}`,
    `Package: ${drive.package}`,
    `Eligible Branches: ${branches}`,
    `Minimum CGPA: ${minCgpa}`,
    `Drive Date: ${driveDateText}`,
    `Application Deadline: ${deadlineText}`
  ];

  if (description) {
    textLines.push(`Description: ${description}`);
  }

  textLines.push(
    '',
    `Log in to the Student Portal to check your eligibility and apply before the deadline:`,
    studentPortalUrl,
    '',
    'Best regards,',
    'Campus Placement Cell (PDMS)'
  );

  const safeName = escapeHtml(student.name || 'Student');
  const safeCompany = escapeHtml(drive.companyName);
  const safeRole = escapeHtml(drive.jobRole);
  const safePackage = escapeHtml(drive.package);
  const safeBranches = escapeHtml(branches);
  const safeMinCgpa = escapeHtml(minCgpa);
  const safeDriveDate = escapeHtml(driveDateText);
  const safeDeadline = escapeHtml(deadlineText);
  const safeDescription = escapeHtml(description);
  const safePortalUrl = escapeHtml(studentPortalUrl);

  const descriptionBlock = safeDescription
    ? `<p style="margin:16px 0 0;color:#475569;font-size:14px;line-height:1.6;"><strong>Role Overview:</strong><br>${safeDescription.replace(/\n/g, '<br>')}</p>`
    : '';

  const html = `
<!DOCTYPE html>
<html lang="en">
<body style="margin:0;padding:0;background-color:#f1f5f9;font-family:Arial,Helvetica,sans-serif;color:#0f172a;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e2e8f0;">
          <tr>
            <td style="background-color:#0f172a;padding:20px 24px;color:#ffffff;">
              <div style="font-size:12px;letter-spacing:1.2px;text-transform:uppercase;color:#34d399;font-weight:bold;">PDMS Placement Alert</div>
              <h1 style="margin:6px 0 0;font-size:20px;line-height:1.3;">${safeCompany} &mdash; ${safeRole}</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:24px;">
              <p style="margin:0 0 14px;font-size:15px;color:#334155;">Hello <strong>${safeName}</strong>,</p>
              <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#475569;">
                A new campus placement opportunity has been approved by the Placement Cell and is now live on PDMS.
              </p>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:12px 16px;font-size:14px;">
                <tr><td style="padding:6px 0;color:#64748b;width:160px;">Company</td><td style="padding:6px 0;font-weight:bold;color:#0f172a;">${safeCompany}</td></tr>
                <tr><td style="padding:6px 0;color:#64748b;">Job Role</td><td style="padding:6px 0;font-weight:bold;color:#0f172a;">${safeRole}</td></tr>
                <tr><td style="padding:6px 0;color:#64748b;">Package</td><td style="padding:6px 0;font-weight:bold;color:#059669;">${safePackage}</td></tr>
                <tr><td style="padding:6px 0;color:#64748b;">Eligible Branches</td><td style="padding:6px 0;color:#0f172a;">${safeBranches}</td></tr>
                <tr><td style="padding:6px 0;color:#64748b;">Minimum CGPA</td><td style="padding:6px 0;color:#0f172a;">${safeMinCgpa}</td></tr>
                <tr><td style="padding:6px 0;color:#64748b;">Drive Date</td><td style="padding:6px 0;color:#0f172a;">${safeDriveDate}</td></tr>
                <tr><td style="padding:6px 0;color:#64748b;">Apply By</td><td style="padding:6px 0;font-weight:bold;color:#dc2626;">${safeDeadline}</td></tr>
              </table>
              ${descriptionBlock}
              <div style="margin:24px 0 8px;">
                <a href="${safePortalUrl}" style="display:inline-block;background-color:#4f46e5;color:#ffffff;text-decoration:none;font-weight:bold;font-size:14px;padding:12px 20px;border-radius:8px;">
                  View Drive &amp; Apply
                </a>
              </div>
            </td>
          </tr>
          <tr>
            <td style="padding:14px 24px;background-color:#f8fafc;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b;">
              Sent automatically by Placement Drive Management System (PDMS).
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`.trim();

  return {
    from: fromAddress,
    to: student.email,
    subject,
    text: textLines.join('\n'),
    html
  };
}

/**
 * Sends email notifications for an approved drive to all registered students.
 * Uses bounded batching so large student lists don't overwhelm SMTP connections.
 */
async function notifyStudentsOfApprovedDrive(drive, students, options = {}) {
  const recipients = (students || []).filter(s => s && typeof s.email === 'string' && s.email.trim());
  const { transporter, mode } = options.transporterOverride
    ? { transporter: options.transporterOverride, mode: options.mode || 'custom' }
    : createTransporter();

  if (recipients.length === 0) {
    return {
      totalStudents: 0,
      sentCount: 0,
      failedCount: 0,
      mode,
      failures: [],
      skippedReason: 'No registered students found.'
    };
  }

  if (mode === 'mock') {
    console.warn('[EmailService] SMTP credentials not configured; simulating email delivery via Nodemailer jsonTransport.');
  }

  const batchSize = options.batchSize || 10;
  let sentCount = 0;
  let failedCount = 0;
  const failures = [];

  try {
    for (let i = 0; i < recipients.length; i += batchSize) {
      const batch = recipients.slice(i, i + batchSize);
      const results = await Promise.allSettled(
        batch.map(student => transporter.sendMail(buildDriveNotificationEmail(drive, student, options.appUrl)))
      );

      results.forEach((result, idx) => {
        const recipient = batch[idx];
        if (result.status === 'fulfilled') {
          sentCount++;
        } else {
          failedCount++;
          failures.push({
            email: recipient.email,
            error: result.reason ? result.reason.message : 'Unknown email error'
          });
        }
      });
    }
  } finally {
    if (typeof transporter.close === 'function') {
      transporter.close();
    }
  }

  console.log(
    `[EmailService] Drive "${drive.companyName} - ${drive.jobRole}" notification (${mode}): ${sentCount} sent, ${failedCount} failed out of ${recipients.length} student(s).`
  );

  return {
    totalStudents: recipients.length,
    sentCount,
    failedCount,
    mode,
    failures
  };
}

module.exports = {
  escapeHtml,
  getSmtpConfig,
  getEmailStatus,
  createTransporter,
  buildDriveNotificationEmail,
  notifyStudentsOfApprovedDrive
};
