import { Link } from 'react-router-dom';
import { Card, CivicFixLogo } from '../components/UI';

function LegalShell({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  return (
    <div className="container narrow" style={{ paddingTop: '2rem', paddingBottom: '3rem' }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '1rem',
          marginBottom: '1.5rem',
        }}
      >
        <Link to="/" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.6rem', textDecoration: 'none', color: 'inherit' }}>
          <CivicFixLogo />
          <span style={{ fontWeight: 700, fontSize: '1.1rem' }}>CivicFix AI</span>
        </Link>
        <div style={{ display: 'flex', gap: '1rem', fontSize: '0.92rem' }}>
          <Link to="/privacy-policy">Privacy Policy</Link>
          <Link to="/terms">Terms &amp; Conditions</Link>
          <Link to="/login">Sign In</Link>
        </div>
      </div>

      <div className="page-heading" style={{ marginBottom: '1.25rem' }}>
        <div>
          <span className="eyebrow">CivicFix AI Legal</span>
          <h1>{title}</h1>
          <p className="muted" style={{ marginTop: '0.35rem' }}>{subtitle}</p>
        </div>
      </div>

      <div style={{ display: 'grid', gap: '1rem' }}>{children}</div>
    </div>
  );
}

export function PrivacyPolicyPage() {
  return (
    <LegalShell
      title="Privacy Policy"
      subtitle="How CivicFix AI collects, uses, and handles information submitted through the platform."
    >
      <Card>
        <h2>1. Information We Collect</h2>
        <p>
          Depending on how you use CivicFix AI, we may collect:
        </p>
        <ul>
          <li><strong>Account details:</strong> Name, email address, phone number (if provided), role, and authentication identifiers (including Google Sign-In profile details for Citizen accounts).</li>
          <li><strong>Complaint information:</strong> Complaint title, description, category, severity, status history, comments, and citizen feedback/ratings.</li>
          <li><strong>Location data:</strong> Latitude, longitude, address, or ward details when you provide or select a complaint location.</li>
          <li><strong>Uploaded media:</strong> Photographs or resolution proof images uploaded with a complaint or status update.</li>
        </ul>
      </Card>

      <Card>
        <h2>2. How Information Is Used</h2>
        <ul>
          <li>To create and manage user accounts and authenticate sessions.</li>
          <li>To route, track, and resolve civic complaints across Citizen, Authority, Worker, and Admin workflows.</li>
          <li>To detect potential duplicate complaints and display transparency timelines and notifications.</li>
          <li>To generate operational analytics and service-level (SLA) tracking for municipal authorities.</li>
        </ul>
      </Card>

      <Card>
        <h2>3. AI-Based Classification and Prioritization</h2>
        <p>
          Complaint text may be processed by the CivicFix AI microservice to suggest categories, estimate severity, calculate priority scores, and identify potential duplicate complaints. Automated suggestions are used to assist routing and prioritization and may be reviewed or updated by authorized municipal staff.
        </p>
      </Card>

      <Card>
        <h2>4. Location and Map Functionality</h2>
        <p>
          When you submit a complaint with a location, coordinates and address details are used to display issues on CivicFix maps and help field workers locate reported problems. Map tiles may be loaded from configured third-party map providers (such as OpenStreetMap or Carto basemaps).
        </p>
      </Card>

      <Card>
        <h2>5. Data Storage and Third-Party Services</h2>
        <p>
          CivicFix AI stores application data in MongoDB and serves uploaded media through the configured backend storage. If you choose Google Sign-In (available for Citizen accounts), authentication is verified using Google OAuth. We do not sell personal information to third parties.
        </p>
      </Card>

      <Card>
        <h2>6. Data Security and Retention</h2>
        <p>
          We use standard technical measures such as hashed passwords, token-based authentication, and role-based access controls to help protect account and complaint data. No online system can guarantee absolute security. Complaint records and status histories are retained as needed for civic operations and auditability.
        </p>
      </Card>

      <Card>
        <h2>7. Your Rights and Contact</h2>
        <p>
          You may review your submitted complaints and account details within the application. For questions, corrections, or data inquiries, please contact{' '}
          <a href="mailto:aryanchaturvedi2006@gmail.com">aryanchaturvedi2006@gmail.com</a>.
        </p>
      </Card>
    </LegalShell>
  );
}

export function TermsPage() {
  return (
    <LegalShell
      title="Terms & Conditions"
      subtitle="Rules and responsibilities for using the CivicFix AI platform."
    >
      <Card>
        <h2>1. Acceptance of Terms</h2>
        <p>
          By accessing or using CivicFix AI, you agree to these Terms &amp; Conditions. If you do not agree, please do not use the platform.
        </p>
      </Card>

      <Card>
        <h2>2. Account Responsibilities</h2>
        <ul>
          <li>You are responsible for maintaining the confidentiality of your login credentials and for activity under your account.</li>
          <li>Google Sign-In is restricted to Citizen accounts; Authority, Worker, and Admin accounts must use their assigned credentials.</li>
          <li>You must provide accurate information and must not impersonate another person or organization.</li>
        </ul>
      </Card>

      <Card>
        <h2>3. Complaint Submission Rules &amp; Acceptable Use</h2>
        <ul>
          <li>Submit only genuine civic issues and accurate location/media details.</li>
          <li>Do not upload unlawful, abusive, defamatory, or malicious content, or attempt to disrupt, overload, or bypass platform security controls.</li>
          <li>Duplicate or invalid complaints may be flagged, linked to an existing complaint, or rejected by authorized staff.</li>
        </ul>
      </Card>

      <Card>
        <h2>4. AI Assistance &amp; Service Availability</h2>
        <p>
          CivicFix AI provides automated classification, duplicate detection, and priority scoring as decision-support tools. Platform availability and response times depend on hosting, network, and municipal operational capacity, and uninterrupted service is not guaranteed.
        </p>
      </Card>

      <Card>
        <h2>5. Limitation of Liability</h2>
        <p>
          To the extent permitted by applicable law, CivicFix AI and its operators are not liable for indirect, incidental, or consequential damages arising from your use of the platform or delays in civic issue resolution.
        </p>
      </Card>

      <Card>
        <h2>6. Contact</h2>
        <p>
          For questions regarding these Terms &amp; Conditions, please contact{' '}
          <a href="mailto:aryanchaturvedi2006@gmail.com">aryanchaturvedi2006@gmail.com</a>.
        </p>
      </Card>
    </LegalShell>
  );
}
