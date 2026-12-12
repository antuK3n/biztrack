<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/*
 * Automated Document Verification stores its verdict beside the file.
 *
 * Kept with the document rather than recomputed on every view for two
 * reasons: the officer must see the SAME verdict the applicant was shown when
 * they chose to keep the file, even after the model is retrained; and OCR
 * takes a second or two, which is acceptable once at upload and not on every
 * page load of the review screen.
 *
 * Nullable: every document uploaded before this existed, and every one the
 * check could not run on, simply has no verdict.
 */
return new class extends Migration
{
    public function up(): void
    {
        Schema::table('application_documents', function (Blueprint $table) {
            $table->json('document_check')->nullable();
        });
    }

    public function down(): void
    {
        Schema::table('application_documents', function (Blueprint $table) {
            $table->dropColumn('document_check');
        });
    }
};
