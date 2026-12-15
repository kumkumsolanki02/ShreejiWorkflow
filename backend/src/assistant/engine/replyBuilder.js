function helpReply(language = 'hi-IN') {
  if (String(language).startsWith('hi')) {
    return [
      'मैं Admin Assistant हूँ (बिना external AI के)। आप मुझसे पूछ / करवा सकते हैं:',
      '• Organization / Location / Employee details',
      '• Dashboard summary · counts (orgs / locations / employees)',
      '• Pending payroll / bank invoice locations',
      '• Attendance देखना या mark करना (Confirm के बाद)',
      '• Overtime set/clear (Confirm)',
      '• Payroll, salary slip, wage/attendance register, bank/client invoice',
      '• Get All Documents / cover letter / statutory PDFs (ESIC, EPF, …)',
      '• Bank invoice / payroll run batch create (Confirm → printed mark)',
      '• Bank/payroll batch history · bank payments summary',
      'उदाहरण:',
      '  - "Dashboard summary दो"',
      '  - "Madanganj location ke get all documents दो"',
      '  - "Lokesh का November overtime 12 hours set करो"',
      '  - "November का bank invoice batch बनाओ"',
      '  - "Kitni locations ka bank invoice pending hai"',
      'Confirm/Cancel लिखकर pending action पूरा करें।',
    ].join('\n');
  }
  return [
    'I am the Admin Assistant (no external AI). I can:',
    '• Org / location / employee details',
    '• Dashboard summary · counts',
    '• Pending payroll / bank invoice locations',
    '• Show or mark attendance (after Confirm)',
    '• Set/clear overtime (Confirm)',
    '• Payroll, salary slip, registers, bank/client invoice',
    '• Get All Documents / cover letter / statutory PDFs',
    '• Create bank invoice / payroll run batches (Confirm → printed)',
    '• Batch history · bank payments summary',
    'Examples:',
    '  - "Give dashboard summary"',
    '  - "Get all documents for Madanganj"',
    '  - "Set Lokesh November overtime to 12 hours"',
    '  - "Create November bank invoice batch"',
    '  - "How many bank invoice locations are pending"',
    'Type Confirm/Cancel to finish a pending action.',
  ].join('\n');
}

function clarify(message) {
  return { reply: message, source: 'validation', success: true };
}

function unknownReply(language = 'hi-IN') {
  return String(language).startsWith('hi')
    ? 'समझ नहीं पाया। Organization, location, employee, attendance, payroll, invoice, get all documents, overtime या dashboard के बारे में पूछें। Help लिखें।'
    : 'I could not understand. Ask about organization, location, employee, attendance, payroll, invoice, documents, overtime, or dashboard. Say help.';
}

module.exports = { helpReply, clarify, unknownReply };
