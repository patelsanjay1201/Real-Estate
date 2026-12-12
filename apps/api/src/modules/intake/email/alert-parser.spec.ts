import { extractAlertFields, htmlToLines } from './alert-parser';

describe('extractAlertFields', () => {
  it('reads "Label: value" lines in any order and ignores other text', () => {
    const f = extractAlertFields(
      [
        'Dear Advertiser,',
        'You have received a new response for your property in Baner, Pune.',
        'Name: Priya Shah',
        'Mobile No.: +91-98765 43210',
        'Email ID: Priya.Shah@Example.com',
        'Message: Looking for a 2 BHK, ready to move',
        'Call our helpline 1800 41 99099 for help.',
      ].join('\n'),
    );
    expect(f).toEqual({
      name: 'Priya Shah',
      phone: '+919876543210',
      email: 'priya.shah@example.com',
      message: 'Looking for a 2 BHK, ready to move',
    });
  });

  it('reads dashes, pipes and labels with the value on the next line', () => {
    const f = extractAlertFields('Buyer Name - Rahul Mehta\nContact Number | 9822012345\nCity\nPune\nRequirement:\n3 BHK near Hinjewadi');
    expect(f).toEqual({ name: 'Rahul Mehta', phone: '9822012345', city: 'Pune', message: '3 BHK near Hinjewadi' });
  });

  it('reads an HTML table, including several label cells on one row', () => {
    const html = `<html><head><style>td{color:red}</style></head><body>
      <p>New lead from your listing</p>
      <table>
        <tr><td><b>Customer Name</b></td><td>Anita&nbsp;Rao</td></tr>
        <tr><td>Phone</td><td>+91 99887 76655</td><td>E-mail</td><td>anita@example.in</td></tr>
        <tr><th>Location</th><th>Wakad</th></tr>
      </table></body></html>`;
    expect(extractAlertFields(htmlToLines(html))).toEqual({
      name: 'Anita Rao',
      phone: '+919988776655',
      email: 'anita@example.in',
      city: 'Wakad',
    });
  });

  it('never takes an unlabelled number or address', () => {
    const f = extractAlertFields('Someone called about your listing from 9876543210.\nWrite to support@portal.example for help.');
    expect(f).toEqual({});
  });

  it('keeps the first value of a field and skips unusable ones', () => {
    const f = extractAlertFields('Mobile: not shared\nPhone: 98200 11122\nPhone: 98200 99999\nName: 12345\nName: Kiran');
    expect(f).toEqual({ phone: '9820011122', name: 'Kiran' });
  });

  it('does not treat the next label as a value', () => {
    expect(extractAlertFields('Email:\nMobile: 9820011122')).toEqual({ phone: '9820011122' });
  });
});
