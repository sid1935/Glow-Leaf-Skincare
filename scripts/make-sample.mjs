// Writes sample-data/Glowleaf_Sample_Roster.xlsx from lib/sample.js, in the same format as the Glowleaf input template.
import * as XLSX from 'xlsx';
import { fileURLToPath } from 'node:url';
import { sampleWorkbook } from '../lib/engine.js';

const wb = sampleWorkbook();
for (const [name, widths] of [['Creators', [11, 18, 30, 11, 13, 10]], ['Invitations', [11, 11, 20, 24, 14, 24]]]) {
  wb.Sheets[name]['!cols'] = widths.map((wch) => ({ wch }));
}
XLSX.writeFile(wb, fileURLToPath(new URL('../sample-data/Glowleaf_Sample_Roster.xlsx', import.meta.url)));
console.log('wrote sample-data/Glowleaf_Sample_Roster.xlsx');
