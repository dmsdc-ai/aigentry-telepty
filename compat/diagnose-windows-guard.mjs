import { diagnoseWindowsGuard } from './platform.mjs';

process.exitCode = diagnoseWindowsGuard();
