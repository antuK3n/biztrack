// The upload files the Appendix 4 cases attach (Input Data: dti-certificate.pdf,
// location-sketch.pdf, tax-declaration.pdf, corrected-dti.pdf, ...). Written
// fresh into the run's scratch folder; each is a one-page PDF that says it is a
// test document, so nothing real is ever uploaded.
//
//   node web/e2e/appendix4/fixtures.cjs <out-dir>
const path = require('node:path')
const fs = require('node:fs')
const { PDFDocument, StandardFonts } = require(path.join(__dirname, '../../node_modules/pdf-lib'))

const FILES = [
  ['dti-certificate.pdf', 'DTI Certificate of Business Name Registration'],
  ['location-sketch.pdf', 'Location sketch and photos'],
  ['tax-declaration.pdf', 'Tax Declaration'],
  ['corrected-dti.pdf', 'DTI Certificate (corrected, complete copy)'],
  ['previous-permit.pdf', "Previous Mayor's Permit"],
  ['affidavit.pdf', 'Affidavit requesting the amendment'],
  ['requirement.pdf', 'Office requirement'],
]

async function make(out) {
  fs.mkdirSync(out, { recursive: true })
  for (const [name, title] of FILES) {
    const doc = await PDFDocument.create()
    const font = await doc.embedFont(StandardFonts.Helvetica)
    const page = doc.addPage([612, 792])
    page.drawText(title, { x: 72, y: 700, size: 18, font })
    page.drawText('Test document for the Appendix 4 test run. Not a real record.', { x: 72, y: 670, size: 11, font })
    fs.writeFileSync(path.join(out, name), await doc.save())
  }
  return FILES.map(([n]) => n)
}

module.exports = { make }

if (require.main === module) {
  make(process.argv[2]).then((names) => console.log(names.join('\n')))
}
