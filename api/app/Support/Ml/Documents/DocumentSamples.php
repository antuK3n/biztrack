<?php

namespace App\Support\Ml\Documents;

use App\Support\Ml\SeededRandom;

/**
 * Generated document text for training the document-type classifier.
 *
 * ── Why generated, and why that is defensible here ─────────────────────────
 *
 * Real permit documents carry names, addresses, TINs and signatures. Training
 * on applicants' uploads would mean copying personal data into a training set
 * — exactly what the Data Privacy Act asks a system not to do without a
 * reason and a safeguard — and BizTrack does not hold enough of them anyway.
 *
 * What tells a DTI certificate from a valid ID from a contract of lease is not
 * WHO is named in it but its standing wording: "Certificate of Business Name
 * Registration", "Know all men by these presents", "Subscribed and sworn to
 * before me". Those phrases are public and fixed by the agencies that issue
 * the documents. So each sample below is that standing wording with invented
 * names, numbers, dates and places, lines dropped at random (a phone photo
 * rarely captures a whole page), and OCR-style character errors added, because
 * what the classifier will actually read is Tesseract's output, not a clean
 * page.
 *
 * Nothing here reproduces a seal, signature or layout — only words — so a
 * sample is useless as a forgery and useful only as text to learn from.
 */
final class DocumentSamples
{
    /** The kinds the classifier tells apart, with the words used to name them to an applicant. */
    public const LABELS = [
        'business_registration' => 'a business registration certificate (DTI, SEC or CDA)',
        'property_document' => 'a tax declaration, land title or property tax clearance',
        'lease_contract' => 'a contract of lease',
        'valid_id' => 'a valid ID',
        'barangay_clearance' => 'a barangay clearance',
        'payment_document' => 'a receipt or payment bill',
        'affidavit' => 'an affidavit or sworn declaration',
        'permit_certificate' => 'a permit or certificate from a government office',
        'sketch_or_photo' => 'a sketch or photo',
        'other' => 'something other than a permit requirement',
    ];

    private const FIRST = ['Juan', 'Maria', 'Jose', 'Ana', 'Ramon', 'Liza', 'Mark', 'Kristine', 'Paolo', 'Grace', 'Ricardo', 'Josefina', 'Allan', 'Teresa', 'Noel', 'Carmela', 'Rodel', 'Evangeline', 'Dennis', 'Marites'];

    private const LAST = ['Dela Cruz', 'Santos', 'Reyes', 'Bautista', 'Garcia', 'Mendoza', 'Villanueva', 'Ramos', 'Aquino', 'Castillo', 'Navarro', 'Pascual', 'Torres', 'Manalo', 'Cruz', 'Flores', 'Gonzales', 'Lim', 'Tan', 'Soriano'];

    private const BARANGAYS = ['Acacia', 'Baritan', 'Bayan-bayanan', 'Catmon', 'Concepcion', 'Dampalit', 'Flores', 'Hulong Duhat', 'Ibaba', 'Longos', 'Maysilo', 'Muzon', 'Niugan', 'Panghulo', 'Potrero', 'San Agustin', 'Santulan', 'Tanong', 'Tinajeros', 'Tonsuya', 'Tugatog'];

    private const STREETS = ['M.H. Del Pilar St.', 'Gen. Luna St.', 'Rizal Ave.', 'P. Aquino Ave.', 'Letre Road', 'Sanciangco St.', 'Leono St.', 'Paez St.', 'Maria Clara St.', 'Dr. Lazcano St.'];

    private const TRADES = ['Sari-Sari Store', 'Carinderia', 'Bakeshop', 'Water Refilling Station', 'Laundry Shop', 'Hardware', 'Beauty Salon', 'Auto Repair', 'Printing Services', 'Rice Retail'];

    /**
     * @return list<array{text: string, label: string}>
     */
    public static function generate(int $perClass, int $seed): array
    {
        $random = new SeededRandom($seed);
        $rows = [];
        foreach (array_keys(self::LABELS) as $label) {
            for ($i = 0; $i < $perClass; $i++) {
                $text = self::sample($label, $random);
                $text = self::dropLines($text, $random, $label === 'valid_id' ? 0.15 : 0.3);
                $text = self::ocrNoise($text, $random, $random->next() * 0.07);
                $rows[] = ['text' => $text, 'label' => $label];
            }
        }

        return $rows;
    }

    /** One clean document of the given kind, invented details, standing wording. */
    public static function sample(string $label, SeededRandom $r): string
    {
        $name = $r->pick(self::FIRST).' '.$r->pick(['A.', 'B.', 'C.', 'D.', 'M.', 'R.', 'S.']).' '.$r->pick(self::LAST);
        $other = $r->pick(self::FIRST).' '.$r->pick(self::LAST);
        $brgy = $r->pick(self::BARANGAYS);
        $street = $r->int(1, 450).' '.$r->pick(self::STREETS);
        $biz = $r->pick(self::LAST).' '.$r->pick(self::TRADES);
        $date = $r->pick(['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']).' '.$r->int(1, 28).', '.$r->int(2019, 2026);
        $num = fn (int $digits) => str_pad((string) $r->int(0, (int) str_repeat('9', $digits)), $digits, '0', STR_PAD_LEFT);
        $amount = number_format($r->int(150, 25000) + $r->int(0, 99) / 100, 2);

        return match ($label) {
            'business_registration' => $r->pick([
                "REPUBLIC OF THE PHILIPPINES\nDEPARTMENT OF TRADE AND INDUSTRY\nCERTIFICATE OF BUSINESS NAME REGISTRATION\nThis certifies that\n{$biz}\nis a business name registered in this office pursuant to the provisions of Act 3883, as amended\nissued to {$name}\nThis certificate is valid from {$date} to five years thereafter\nBusiness Name No. ".$num(7)."\nTerritorial Scope: City / Municipality\nBNRS Secretary",
                "SECURITIES AND EXCHANGE COMMISSION\nCERTIFICATE OF INCORPORATION\nKNOW ALL PERSONS BY THESE PRESENTS\nThis is to certify that the Articles of Incorporation of\n".strtoupper($biz)." CORPORATION\nwere duly approved and registered by this Commission\nSEC Registration Number CS".$r->int(2015, 2026).$num(5)."\nissued on {$date}\nRevised Corporation Code of the Philippines",
                "COOPERATIVE DEVELOPMENT AUTHORITY\nCERTIFICATE OF REGISTRATION\nThis is to certify that the\n{$brgy} Multi-Purpose Cooperative\nhas been duly registered under Republic Act 9520, the Philippine Cooperative Code of 2008\nRegistration No. 9520-".$num(8)."\nGiven this {$date}",
                "DTI Business Name Registration\nCertificate No. ".$num(7)."\nBusiness Name: {$biz}\nOwner: {$name}\nScope: City of Malabon\nValid until {$date}\nDepartment of Trade and Industry",
            ]),
            'property_document' => $r->pick([
                "Republic of the Philippines\nProvince of Metro Manila\nCity of Malabon\nTAX DECLARATION OF REAL PROPERTY\nTD/ARP No. ".$num(2).'-'.$num(4).'-'.$num(5)."\nProperty Index No. ".$num(3).'-'.$num(2).'-'.$num(3)."\nOwner: {$name}\nLocation of Property: {$street}, Barangay {$brgy}\nKind of Property: Land / Building\nActual Use: Residential Commercial\nMarket Value PHP {$amount}\nAssessed Value PHP {$amount}\nCity Assessor",
                "TRANSFER CERTIFICATE OF TITLE\nNo. T-".$num(6)."\nRegistry of Deeds for the City of Malabon\nIT IS HEREBY CERTIFIED that certain land situated in Barangay {$brgy}\nbounded and described as follows\nLot ".$r->int(1, 40).' Block '.$r->int(1, 20)."\ncontaining an area of ".$r->int(40, 400)." square meters\nis registered in accordance with the provisions of the Property Registration Decree in the name of {$name}\nRegister of Deeds",
                "OFFICE OF THE CITY TREASURER\nREAL PROPERTY TAX CLEARANCE\nThis is to certify that the real property taxes on the property declared under Tax Declaration No. ".$num(5)."\nin the name of {$name}\nlocated at Barangay {$brgy}\nhave been paid up to the year ".$r->int(2024, 2026)."\nOfficial Receipt No. ".$num(7)."\nCity Treasurer",
            ]),
            'lease_contract' => $r->pick([
                "CONTRACT OF LEASE\nKNOW ALL MEN BY THESE PRESENTS\nThis Contract of Lease is made and entered into by and between\n{$other}, of legal age, Filipino, hereinafter referred to as the LESSOR\nand\n{$name}, of legal age, hereinafter referred to as the LESSEE\nThe LESSOR hereby leases unto the LESSEE the commercial space located at {$street}, Barangay {$brgy}, Malabon City\nfor a term of ".$r->int(1, 5)." years\nmonthly rental of PHP {$amount} payable in advance\ntwo months deposit and one month advance\nIN WITNESS WHEREOF the parties have signed this contract\nSIGNED IN THE PRESENCE OF",
                "LEASE AGREEMENT\nThe Lessor agrees to rent to the Lessee the stall / space at {$street}\nRental: PHP {$amount} per month\nTerm of the lease: from {$date}\nThe Lessee shall not sublease the premises without the written consent of the Lessor\nLessor: {$other}\nLessee: {$name}\nWitnesses",
            ]),
            'valid_id' => $r->pick([
                "REPUBLIKA NG PILIPINAS\nRepublic of the Philippines\nPAMBANSANG PAGKAKAKILANLAN\nPhilippine Identification Card\n".$num(4).'-'.$num(4).'-'.$num(4).'-'.$num(4)."\nApelyido / Last Name\n".strtoupper($r->pick(self::LAST))."\nMga Pangalan / Given Names\n".strtoupper($r->pick(self::FIRST))."\nPetsa ng Kapanganakan / Date of Birth\n{$date}\nTirahan / Address\n{$street} {$brgy} Malabon",
                "REPUBLIC OF THE PHILIPPINES\nDEPARTMENT OF TRANSPORTATION\nLAND TRANSPORTATION OFFICE\nNON-PROFESSIONAL DRIVER'S LICENSE\nLast Name, First Name, Middle Name\n".strtoupper($name)."\nNationality PHL Sex M\nDate of Birth {$date}\nLicense No. N0".$r->int(1, 9).'-'.$num(2).'-'.$num(6)."\nExpiration Date\nAgency Code\nBlood Type O+\nRestrictions 1,2",
                "UNIFIED MULTI-PURPOSE ID\nCRN-".$num(4).'-'.$num(7).'-'.$num(1)."\nSURNAME ".strtoupper($r->pick(self::LAST))."\nGIVEN NAME ".strtoupper($r->pick(self::FIRST))."\nDATE OF BIRTH\nADDRESS {$brgy} MALABON CITY",
                "REPUBLIKA NG PILIPINAS\nPASAPORTE\nPASSPORT\nType P Country Code PHL\nPassport No. P".$num(7)."A\nSurname ".strtoupper($r->pick(self::LAST))."\nGiven names\nDate of birth {$date}\nPlace of birth MALABON\nDate of expiry",
                "PHILIPPINE POSTAL CORPORATION\nPOSTAL IDENTITY CARD\nPRN ".$num(12)."\nName ".strtoupper($name)."\nAddress {$street} {$brgy}\nValid until {$date}",
            ]),
            'barangay_clearance' => $r->pick([
                "Republic of the Philippines\nCity of Malabon\nBARANGAY {$brgy}\nOFFICE OF THE PUNONG BARANGAY\nBARANGAY BUSINESS CLEARANCE\nTO WHOM IT MAY CONCERN\nThis is to certify that {$name}\nowner of {$biz}\nlocated at {$street}, Barangay {$brgy}\nhas complied with the requirements of this barangay and is hereby granted clearance to operate\nissued upon the request of the above-named person for business permit purposes\nPunong Barangay\nOR No. ".$num(7)."\nDate issued {$date}",
                "BARANGAY CLEARANCE\nBarangay {$brgy}, Malabon City\nThis is to certify that {$name} is a bona fide resident of this barangay\nand has no derogatory record on file in this office\nThis clearance is issued for whatever legal purpose it may serve\nBarangay Captain\nKagawad",
            ]),
            'payment_document' => $r->pick([
                "OFFICIAL RECEIPT\nRepublic of the Philippines\nAccountable Form No. 51\nOriginal\nNo. ".$num(7)."\nDate {$date}\nAgency City Government of Malabon\nPayor {$name}\nNature of Collection   Account Code   Amount\nMayor's Permit Fee   PHP {$amount}\nBusiness Tax\nGarbage Fee\nTOTAL PHP {$amount}\nAmount in words\nCash  Check  Money Order\nReceived the amount stated above\nCollecting Officer",
                "CITY OF MALABON\nBUSINESS PERMITS AND LICENSING OFFICE\nTAX ORDER OF PAYMENT\nReference No. TOP-2026-".$num(6)."\nBusiness Name {$biz}\nOwner {$name}\nBusiness tax  PHP {$amount}\nMayor's permit fee\nSanitary inspection fee\nFire safety inspection fee\nTOTAL AMOUNT DUE PHP {$amount}\nPay at the City Treasurer's Office",
                "ASSESSMENT OF FEES\nBusiness Permit Fees and Charges\nApplication No. BIZ-2026-".$num(5)."\nAssessed by BPLO\nTotal Assessment PHP {$amount}\nPayment due on or before {$date}",
            ]),
            'affidavit' => $r->pick([
                "AFFIDAVIT OF UNDERTAKING\nI, {$name}, of legal age, Filipino, and a resident of {$street}, Malabon City, after having been duly sworn in accordance with law, hereby depose and say\nThat I am the owner of {$biz}\nThat no substantial changes have been made to the building\nIN WITNESS WHEREOF I have hereunto set my hand this {$date}\nAffiant\nSUBSCRIBED AND SWORN to before me this {$date}\nNotary Public\nDoc. No. ".$r->int(1, 400).'  Page No. '.$r->int(1, 90).'  Book No. '.$r->int(1, 9).'  Series of '.$r->int(2024, 2026),
                "SWORN DECLARATION\nI, {$name}, hereby declare under oath that the information I have given in this application is true and correct\nand that I will comply with the zoning ordinance of the City of Malabon\nAffiant\nSUBSCRIBED AND SWORN TO before me\nNotary Public until December 31\nPTR No. IBP No. Roll No.",
                "AFFIDAVIT\nREPUBLIC OF THE PHILIPPINES) S.S.\nCITY OF MALABON )\nI, {$name}, Filipino, of legal age, after having been sworn to in accordance with law, depose and state\nThat the foregoing statements are true\nAFFIANT FURTHER SAYETH NAUGHT\nNotary Public",
            ]),
            'permit_certificate' => $r->pick([
                "Republic of the Philippines\nCity of Malabon\nOFFICE OF THE CITY MAYOR\nBUSINESS PERMIT\nMayor's Permit No. MP-".$r->int(2023, 2026).'-'.$num(6)."\nis hereby granted to {$name}\nto operate {$biz}\nlocated at {$street}, Barangay {$brgy}\nThis permit is valid until December 31 and is subject to revocation for violation of city ordinances\nCity Mayor",
                "OFFICE OF THE BUILDING OFFICIAL\nCERTIFICATE OF OCCUPANCY\nNo. ".$num(6)."\nThis certifies that the building located at {$street}, {$brgy}\nhas been completed in accordance with the National Building Code of the Philippines (PD 1096)\nand is hereby allowed to be occupied\nBuilding Official",
                "BUREAU OF FIRE PROTECTION\nFIRE SAFETY INSPECTION CERTIFICATE\nFSIC No. ".$num(8)."\nBy virtue of the provisions of RA 9514 otherwise known as the Fire Code of the Philippines of 2008\nthe establishment {$biz}\nis hereby certified to have complied with fire safety requirements\nFire Marshal",
                "CITY HEALTH OFFICE\nSANITARY PERMIT TO OPERATE\nPermit No. ".$num(6)."\nissued to {$biz}\nPursuant to PD 856 Code on Sanitation of the Philippines\nValid until {$date}\nCity Health Officer",
                "CITY PLANNING AND DEVELOPMENT OFFICE\nLOCATIONAL CLEARANCE\nZoning Administrator\nThe project {$biz} at {$street} conforms with the Comprehensive Land Use Plan and Zoning Ordinance",
            ]),
            'sketch_or_photo' => $r->pick([
                "LOCATION SKETCH\nNot drawn to scale\nN\n".$r->pick(self::STREETS)."\n".$r->pick(self::STREETS)."\nChurch\nSchool",
                "VICINITY MAP\n".$r->pick(self::STREETS)."\nMarket\nBarangay Hall\nN",
                $r->pick(self::STREETS)."\n{$biz}",
                strtoupper($biz)."\nOPEN",
                "N\nsketch\n".$r->pick(self::STREETS),
                $r->pick(['Store', 'Bakery', 'Laundry', 'Hardware', 'Water Station']),
            ]),
            'other' => $r->pick([
                "MENU\nAdobo 120\nSinigang na baboy 150\nPancit Malabon 180\nRice 20\nIced tea 35",
                "Dear Sir or Madam\nI am writing to ask about the schedule of the seminar next week\nThank you very much\nRespectfully yours\n{$name}",
                "Grocery list\neggs\nmilk\nsugar\ncoffee\nbread\ndetergent",
                "REPORT CARD\nLearner's Progress Report\nGrade 6 Section Sampaguita\nMathematics 89\nEnglish 91\nFilipino 92\nGeneral Average",
                "SALES INVOICE\nSOLD TO {$name}\nQTY  UNIT  DESCRIPTION  AMOUNT\n2 pcs  T-shirt  PHP {$amount}\nThank you, come again",
                "Meeting notes\nAgenda: planning for the fiesta\nBudget for decorations\nAssigned to {$other}",
                "Happy Birthday! Wishing you all the best\nFrom {$other}",
            ]),
        };
    }

    /** Lose some lines the way a cropped or partly shaded photo does. Never all of them. */
    private static function dropLines(string $text, SeededRandom $r, float $share): string
    {
        $lines = explode("\n", $text);
        $kept = array_values(array_filter($lines, fn () => $r->next() >= $share));

        return implode("\n", $kept === [] ? [$lines[0]] : $kept);
    }

    /** Character errors of the kind Tesseract makes on a phone photo. */
    public static function ocrNoise(string $text, SeededRandom $r, float $rate): string
    {
        $swap = ['o' => '0', 'O' => '0', 'l' => '1', 'I' => 'l', 'i' => 'l', 'e' => 'c', 's' => '5', 'S' => '5', 'B' => '8', 'g' => '9', 'a' => 'o', 'n' => 'r', 'u' => 'v'];
        $out = '';
        $length = strlen($text);
        for ($i = 0; $i < $length; $i++) {
            $ch = $text[$i];
            if ($ch !== "\n" && $r->next() < $rate) {
                $roll = $r->next();
                if ($roll < 0.6 && isset($swap[$ch])) {
                    $out .= $swap[$ch];
                } elseif ($roll < 0.8) {
                    // dropped character
                } else {
                    $out .= $ch.' ';
                }

                continue;
            }
            $out .= $ch;
        }

        return $out;
    }
}
