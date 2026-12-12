<?php

namespace App\Support\Ml\Documents;

/**
 * Which kind of document each upload slot is supposed to receive.
 *
 * Keyed on document_types.code, the same codes the wizard and the office
 * sheets upload against. A slot not listed here gets the readability check
 * only: its requirement is too broad to call a file wrong ("Other
 * Requirements", a special power of attorney, an OBO plan set), and a
 * mismatch warning that fires on a legitimate file teaches applicants to
 * ignore every warning.
 *
 * Kinds are the classifier's labels (DocumentSamples::LABELS).
 */
final class ExpectedDocumentKinds
{
    private const MAP = [
        // Business permit requirements (RequiredDocuments)
        'DTI_SEC_CDA' => ['business_registration'],
        'LAND_TITLE' => ['property_document'],
        'LEASE_CONTRACT' => ['lease_contract'],
        'LESSOR_PERMIT' => ['permit_certificate'],
        'LOCATION_SKETCH' => ['sketch_or_photo'],
        'PRIOR_PERMIT' => ['permit_certificate'],
        'VALID_ID' => ['valid_id'],
        'BRGY_CLEARANCE' => ['barangay_clearance'],
        'AMEND_AFFIDAVIT' => ['affidavit'],
        // Office sheet checklists
        'ZONING_REQ_TAX_DECLARATION' => ['property_document'],
        'ZONING_REQ_TCT' => ['property_document'],
        'ZONING_REQ_RPT_CLEARANCE' => ['property_document'],
        'ZONING_REQ_DECLARATION' => ['affidavit'],
        'ZONING_REQ_LEASE' => ['lease_contract'],
        'ZONING_REQ_DTI_SEC' => ['business_registration'],
        'ZONING_REQ_SKETCH' => ['sketch_or_photo'],
        'FSIC_REQ_VALID_COO' => ['permit_certificate'],
        'FSIC_REQ_BPLO_ASSESSMENT_NEW' => ['payment_document'],
        'FSIC_REQ_NO_CHANGES_AFFIDAVIT' => ['affidavit'],
        'CEC_REQ_PREVIOUS' => ['permit_certificate'],
    ];

    /** @return list<string>|null null when this slot gets no type check */
    public static function for(?string $documentTypeCode): ?array
    {
        return $documentTypeCode === null ? null : (self::MAP[$documentTypeCode] ?? null);
    }
}
