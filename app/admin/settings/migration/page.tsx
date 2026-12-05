import { MigrationManager } from "@/components/migration-manager";
import { BackupManager } from "@/components/backup-manager";

export default function AdminSettingsMigrationPage() {
  return (
    <div className="admin-page">
      <div className="admin-page-header">
        <h1 className="admin-page-title">内容迁移与备份</h1>
        <p className="admin-page-description">
          导出当前站点内容，或导入 QuietPress 内容包完成站点迁移。
        </p>
      </div>
      <MigrationManager />
      <BackupManager />
    </div>
  );
}
