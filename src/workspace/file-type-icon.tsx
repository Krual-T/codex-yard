import { CodeXml, File, FileArchive, FileImage, FileJson, Folder } from 'lucide-react';
import { fileType } from './file-type.ts';
import { WorkspaceIcon } from './workspace-icon.tsx';

export function FileTypeIcon({ name, size = 16, directory = false }: { name: string; size?: number; directory?: boolean }) {
  const type = fileType(name);
  if (directory) return <Folder size={size} aria-hidden="true" />;
  if (type === 'document') return <WorkspaceIcon name="fileWord" size={size} />;
  if (type === 'spreadsheet') return <WorkspaceIcon name="fileExcel" size={size} />;
  if (type === 'presentation') return <WorkspaceIcon name="filePowerPoint" size={size} />;
  if (type === 'pdf') return <WorkspaceIcon name="filePdf" size={size} />;
  if (type === 'text') return <WorkspaceIcon name="fileText" size={size} />;
  const Icon = type === 'image' ? FileImage : type === 'notebook' ? FileJson : type === 'code' ? CodeXml : type === 'archive' ? FileArchive : File;
  return <Icon size={size} aria-hidden="true" />;
}
