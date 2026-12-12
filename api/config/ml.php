<?php

/*
 * The two machine-learning features, and the switches to turn each off
 * without a deploy. Both default on; turning one off returns BizTrack to its
 * behaviour before it existed (no suggestions in the PSIC picker, no verdict
 * on uploads), because nothing downstream depends on either.
 */
return [
    'psic_suggestions' => (bool) env('ML_PSIC_SUGGESTIONS', true),

    'document_check' => (bool) env('ML_DOCUMENT_CHECK', true),

    // Where Tesseract is, when it is not on one of the usual paths.
    'tesseract' => env('TESSERACT_PATH'),
];
