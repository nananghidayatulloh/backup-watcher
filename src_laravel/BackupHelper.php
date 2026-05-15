<?php
// app/Helpers/BackupHelper.php

namespace App\Helpers;

use Illuminate\Support\Facades\Storage;

class BackupHelper
{
    protected static $watchFolder = '/tmp/backup-queue';
    
    public static function queueBackup($filePath, $originalName)
    {
        if (!file_exists(self::$watchFolder)) {
            mkdir(self::$watchFolder, 0755, true);
        }
        
        $datePath = date('Y/m/d');
        $targetDir = self::$watchFolder . '/' . $datePath;
        
        if (!file_exists($targetDir)) {
            mkdir($targetDir, 0755, true);
        }
        
        $uniqueId = uniqid();
        $targetPath = $targetDir . '/' . $uniqueId . '_' . $originalName;
        
        copy($filePath, $targetPath);
        
        \Log::info('File queued for backup', [
            'original' => $originalName,
            'queued_to' => $targetPath
        ]);
        
        return $targetPath;
    }
}