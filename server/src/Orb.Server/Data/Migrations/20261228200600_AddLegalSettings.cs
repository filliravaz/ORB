using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Orb.Server.Data.Migrations
{
    /// <inheritdoc />
    public partial class AddLegalSettings : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "legal_settings",
                columns: table => new
                {
                    Id = table.Column<int>(type: "integer", nullable: false),
                    DataControllerName = table.Column<string>(type: "character varying(120)", maxLength: 120, nullable: false),
                    DataControllerContact = table.Column<string>(type: "character varying(200)", maxLength: 200, nullable: false),
                    DataLocation = table.Column<string>(type: "character varying(200)", maxLength: 200, nullable: false),
                    SupervisoryAuthority = table.Column<string>(type: "character varying(200)", maxLength: 200, nullable: false),
                    DeletionRequestUrl = table.Column<string>(type: "character varying(300)", maxLength: 300, nullable: false),
                    RetentionSummary = table.Column<string>(type: "character varying(500)", maxLength: 500, nullable: false),
                    UpdatedAt = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("PK_legal_settings", x => x.Id);
                });
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "legal_settings");
        }
    }
}
