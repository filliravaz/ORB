using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Orb.Server.Data.Migrations
{
    /// <inheritdoc />
    public partial class AddCanViewTelemetry : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<bool>(
                name: "CanViewTelemetry",
                table: "users",
                type: "boolean",
                nullable: false,
                defaultValue: false);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "CanViewTelemetry",
                table: "users");
        }
    }
}
