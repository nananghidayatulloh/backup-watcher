<?php
// app/Http/Controllers/UploadController.php

namespace App\Http\Controllers;

use App\Helpers\BackupHelper;
use Illuminate\Http\Request;

class UploadController extends Controller
{
    public function upload(Request $request)
    {
        $request->validate([
            'document' => 'required|file|max:20480'
        ]);
        
        $file = $request->file('document');
        $originalName = $file->getClientOriginalName();
        
        $storedPath = $file->store('uploads', 'local');
        $fullPath = Storage::disk('local')->path($storedPath);
        
        BackupHelper::queueBackup($fullPath, $originalName);
        
        return response()->json([
            'success' => true,
            'message' => 'File uploaded and queued for backup',
            'path' => $storedPath
        ]);
    }
}